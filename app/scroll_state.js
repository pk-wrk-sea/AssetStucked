"use strict";

const workspaceScroll = new Map();
const scrollRegions = ".table-wrap, .config-code, .port-map, .company-cards";
const focusIdentity = ["data-config-field", "data-action", "data-section", "data-index", "data-column", "data-sort-table",
  "data-table-search", "data-id", "data-key", "data-config-sort"];

function scrollNodes(root) {
  return [root, ...root.querySelectorAll(scrollRegions)];
}

function rememberScroll(root) {
  for (const owner of [root, ...root.querySelectorAll("[data-scroll-context]")]) {
    const key = owner.dataset.scrollContext;
    if (!key) continue;
    const nodes = scrollNodes(owner);
    if (nodes.length > 1 || !workspaceScroll.has(key))
      workspaceScroll.set(key, nodes.map(node => [node.scrollTop, node.scrollLeft]));
  }
}

function restoreScroll(root, key) {
  const prior = workspaceScroll.get(key);
  if (!prior) return;
  scrollNodes(root).forEach((node, index) => {
    if (prior[index]) [node.scrollTop, node.scrollLeft] = prior[index];
  });
}

function replaceScrolled(root, html, key, pageScroll = [window.scrollX, window.scrollY]) {
  if (!root) return;
  const previousKey = root.dataset.scrollContext;
  rememberScroll(root);
  const focused = document.activeElement;
  const inside = root.contains(focused) && focused !== root;
  const id = inside && focused.id;
  const attributes = inside ? focusIdentity.filter(name => focused.hasAttribute(name)) : [];
  const selection = inside && typeof focused.selectionStart === "number" ? [focused.selectionStart, focused.selectionEnd] : null;
  root.dataset.scrollContext = key;
  root.innerHTML = html;
  const replacement = previousKey === key && inside && (id ? document.getElementById(id) :
    attributes.length && [...root.querySelectorAll("input,select,button,textarea")].find(node =>
      attributes.every(name => node.getAttribute(name) === focused.getAttribute(name))));
  if (replacement && root.contains(replacement)) {
    replacement.focus({preventScroll: true});
    if (selection && typeof replacement.selectionStart === "number") replacement.setSelectionRange(...selection);
  }
  restoreScroll(root, key);
  window.scrollTo(...pageScroll);
  const first = root.firstElementChild;
  requestAnimationFrame(() => {
    if (!root.isConnected || root.dataset.scrollContext !== key || root.firstElementChild !== first) return;
    restoreScroll(root, key);
    window.scrollTo(...pageScroll);
  });
}
