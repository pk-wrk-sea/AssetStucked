"""Run the shared read-only Collector and report SSH negotiation failures safely."""
import json
import re
import sys
from pathlib import Path

import collector_worker as worker
from collector_worker import Failure, emit
from paramiko import transport
from paramiko.kex_gex import KexGex, KexGexSHA256
from paramiko.message import Message
from paramiko.ssh_exception import AuthenticationException, BadAuthenticationType, IncompatiblePeer

from ssh_settings import AUTH_METHODS, KEX_ALGORITHMS, allowed_kex, legacy_host_key_endpoint
from analysis_defaults import OPTIONAL_ANALYSIS_COMMANDS

original_dispatcher = worker.ssh_dispatcher
COMMAND_UNAVAILABLE = re.compile(r"(?im)^\s*(?:%\s*(?:invalid|error|unknown|incomplete|ambiguous|authorization|not supported)|error:|unrecognized command|invalid input|permission denied|invalid command)")


def analysis_dispatcher(device_type):
    driver = original_dispatcher(device_type)

    class AnalysisDriver(driver):
        def send_command(self, command_string, *args, **kwargs):
            output = super().send_command(command_string, *args, **kwargs)
            command = " ".join(command_string.casefold().split())
            if command in OPTIONAL_ANALYSIS_COMMANDS and COMMAND_UNAVAILABLE.search(output):
                # The shared read-channel already streamed the device's original response.
                # Suppress the exception only for recognized analysis commands.
                emit("command_unavailable")
                return ""
            return output

    return AnalysisDriver

NEGOTIATION_ERRORS = {
    "Incompatible ssh server (no acceptable macs)": "SshMacMismatch",
    "Incompatible ssh peer (no acceptable kex algorithm)": "SshKexMismatch",
    "Incompatible ssh peer (no acceptable host key)": "SshHostKeyMismatch",
    "Incompatible ssh server (no acceptable ciphers)": "SshCipherMismatch",
}
LEGACY_AES_CBC_CIPHERS = {"aes128-cbc", "aes192-cbc", "aes256-cbc"}
SSH_AUTH_TIMEOUT = 30


class GroupExchange2048:
    min_bits = 2048

    def _parse_kexdh_gex_group(self, message):
        if Message(message.get_remainder()).get_mpint().bit_length() < self.min_bits:
            raise IncompatiblePeer("SSH group exchange modulus below 2048 bits")
        return super()._parse_kexdh_gex_group(message)


class GroupExchangeSha1(GroupExchange2048, KexGex):
    pass


class GroupExchangeSha256(GroupExchange2048, KexGexSHA256):
    pass


class NodeLedgerAuth(worker.PasswordOnlyAuth):
    def _parse_userauth_failure(self, message):
        if self.auth_method == "keyboard-interactive":
            copy = Message(message.get_remainder())
            allowed, partial = copy.get_list(), copy.get_boolean()
            self.transport.interactive_rejected = (
                self.transport.interactive_answered and "keyboard-interactive" in allowed and not partial
            )
        return super()._parse_userauth_failure(message)


def run(request):
    selected = allowed_kex(request.pop("kex", None))
    compatibility = request.pop("sshCompatibility", False) is True and request.get("protocol") == "Ssh"
    authentication = request.pop("sshAuth", "auto")
    auth_details = {}
    exception = legacy_host_key_endpoint(request.pop("legacyHostKey", None))
    rsa_allowed = (
        request.get("protocol") == "Ssh"
        and exception == {"host": request.get("host"), "port": request.get("port")}
    )
    sha1_mac_allowed = False
    aes_cbc_allowed = False
    negotiated = False

    class NodeLedgerTransport(worker.StrongTransport):
        interactive_answered = False
        interactive_rejected = False
        disconnect_reason = None
        _kex_info = worker.StrongTransport._kex_info | {
            "diffie-hellman-group-exchange-sha1": GroupExchangeSha1,
            "diffie-hellman-group-exchange-sha256": GroupExchangeSha256,
        }

        def __init__(self, *args, **kwargs):
            disabled = dict(kwargs.get("disabled_algorithms") or {})
            disabled["kex"] = [name for name in KEX_ALGORITHMS if name not in selected]
            if rsa_allowed:
                disabled["keys"] = [name for name in disabled.get("keys", ()) if name != "ssh-rsa"]
            if sha1_mac_allowed:
                disabled["macs"] = [name for name in disabled.get("macs", ()) if name != "hmac-sha1"]
            if aes_cbc_allowed:
                disabled["ciphers"] = [name for name in disabled.get("ciphers", ()) if name not in LEGACY_AES_CBC_CIPHERS]
            kwargs["disabled_algorithms"] = disabled
            super().__init__(*args, **kwargs)

        def auth_password(self, username, password, event=None, fallback=False):
            # Netmiko sets the TCP, banner, and authentication timeouts to the
            # same value. A reachable device can still take longer to check AAA.
            self.auth_timeout = SSH_AUTH_TIMEOUT
            auth_details["method"] = "password"
            try:
                if authentication == "interactive":
                    remaining = self.auth_password_prompt(username, password)
                else:
                    try:
                        remaining = super().auth_password(username, password, event, fallback=False)
                    except BadAuthenticationType as error:
                        if "keyboard-interactive" not in error.allowed_types:
                            auth_details["reason"] = "method"
                            auth_details["methods"] = [name for name in AUTH_METHODS if name in error.allowed_types]
                            raise
                        remaining = self.auth_password_prompt(username, password)
                if remaining:
                    auth_details["reason"] = "additional"
                    auth_details["methods"] = [name for name in AUTH_METHODS if name in remaining]
                    raise AuthenticationException("Additional authentication is required.")
                return remaining
            except AuthenticationException as error:
                if "reason" not in auth_details:
                    if str(error) == "Authentication timeout.":
                        auth_details.update(reason="timeout", timeout=SSH_AUTH_TIMEOUT)
                    elif not self.is_active():
                        auth_details.update(reason="closed", disconnect=self.disconnect_reason)
                    else:
                        auth_details["reason"] = "incomplete"
                raise

        def auth_password_prompt(self, username, password):
            auth_details["method"] = "keyboard-interactive"

            def answer(_title, _instructions, prompts):
                if not prompts:
                    return []
                if self.interactive_answered:
                    auth_details["reason"] = "additional"
                elif len(prompts) != 1:
                    auth_details["reason"] = "multiple"
                else:
                    prompt, echo = prompts[0]
                    label = re.sub(r"\x1b\[[0-9;]*m", "", prompt).strip().rstrip(":?").strip().casefold()
                    known = {
                        "password", "enter password", "enter your password", "user password", "login password", "your password",
                        f"password for {username.casefold()}", f"{username.casefold()}'s password",
                    }
                    if not echo and label in known:
                        self.interactive_answered = True
                        return [password]
                    auth_details["reason"] = "echo" if echo else "prompt"
                raise AuthenticationException("Unsupported keyboard-interactive prompt.")

            try:
                return self.auth_interactive(username, answer)
            except AuthenticationException as error:
                if isinstance(error, BadAuthenticationType):
                    auth_details["reason"] = "method"
                    auth_details["methods"] = [name for name in AUTH_METHODS if name in error.allowed_types]
                worker.PASSWORD_REJECTED = self.interactive_rejected
                raise

        def _parse_disconnect(self, message):
            self.disconnect_reason = Message(message.get_remainder()).get_int()
            return super()._parse_disconnect(message)

        def _parse_kex_init(self, message):
            nonlocal negotiated
            super()._parse_kex_init(message)
            negotiated = True
            if self.kex_engine is not None:
                kex = next((key for key, engine in self._kex_info.items() if type(self.kex_engine) is engine), "")
                emit("ssh_algorithms", kex=kex, mac=self.remote_mac, hostKey=self.host_key_type)

    transport.AuthHandler = NodeLedgerAuth
    worker.StrongTransport = NodeLedgerTransport
    worker.ssh_dispatcher = analysis_dispatcher
    while True:
        try:
            worker.main(request)
            return
        except Exception as error:
            code = failure_code(error)
            if code == "UnsupportedAuthentication" and request["protocol"] == "Ssh":
                emit("error", code=code, authDetails=auth_details)
                return
            if not compatibility or negotiated:
                raise
            if code == "SshMacMismatch" and not sha1_mac_allowed:
                sha1_mac_allowed = True
            elif code == "SshHostKeyMismatch" and not rsa_allowed:
                rsa_allowed = True
            elif code == "SshCipherMismatch" and not aes_cbc_allowed:
                aes_cbc_allowed = True
            else:
                raise


def failure_code(error):
    code = error.code if isinstance(error, Failure) else "Transport"
    for _ in range(8):
        if error is None:
            break
        if isinstance(error, IncompatiblePeer):
            if str(error) == "SSH group exchange modulus below 2048 bits":
                return "SshGroupTooSmall"
            return NEGOTIATION_ERRORS.get(str(error), "SshNegotiation")
        error = error.__cause__ or error.__context__
    return code


if __name__ == "__main__":
    try:
        line = sys.stdin.readline(131073)
        if len(line) > 131072 or not line.endswith("\n"):
            raise Failure("Transport")
        run(json.loads(line))
    except Exception as error:
        emit("error", code=failure_code(error))
