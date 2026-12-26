"""Collect the read-only IOS evidence used by Config Analysis."""

DEFAULT_COMMANDS = (
    "show running-config", "show version", "show inventory",
    "show interfaces description", "show ip interface brief", "show interfaces status",
    "show vlan brief", "show interfaces trunk", "show ip route 0.0.0.0 0.0.0.0",
    "show ip eigrp neighbors", "show ip ospf neighbor", "show spanning-tree detail",
    "show power inline", "show cdp neighbors detail",
    "show spanning-tree summary", "show spanning-tree", "show interfaces switchport",
    "show etherchannel summary", "show mac address-table", "show lldp neighbors detail",
    "show interfaces status err-disabled", "show switch", "show stackwise-virtual", "show switch virtual",
    "show ip route", "show ip protocols", "show ip interface", "show standby brief",
    "show vrrp brief", "show glbp brief", "show spanning-tree root", "show spanning-tree blockedports",
    "show ip arp", "show ip bgp summary", "show vrf", "show voice port summary", "show dial-peer voice summary",
)
OPTIONAL_ANALYSIS_COMMANDS = frozenset(DEFAULT_COMMANDS[2:]) | {
    "show ip route", "show spanning-tree", "show spanning-tree summary",
}
