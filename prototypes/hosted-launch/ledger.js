const tasks = {
  t193: ["Add the hosted contract schemas", "b8e79692"],
  t194: ["Scaffold the hosted Worker with its D1 schema and deploy definition", "913123c9"],
  t195: ["Add the PrdRoom Durable Object with its SQLite and R2 bodies", "de52b9f4"],
  t196: ["Decide hosted access with the policy function", "78108524"],
  t197: ["Sign people in and give each a personal workspace", "ee78c9e7"],
  t198: ["Resolve request principals and load policy facts", "007cfbcc"],
  t306: ["Sign in with Cloudflare and confirm its first sign-in by magic link", null],
};
const sections = [
  [
    "contract",
    "Hosted contract",
    ["t193"],
    "A workspace owns its PRDs, membership, repository connections and subscription.",
  ],
  ["policy", "Policy", ["t196", "t198"], "Access is granted to a whole PRD in v1."],
  [
    "storage",
    "Worker and storage",
    ["t194", "t195", "t198"],
    "Each PRD has a stable identity independent of its title, with its own sections, spec, tasks, comments, revisions and room.",
  ],
  [
    "accounts",
    "Accounts and workspaces",
    ["t197"],
    "Sign-up gives a person a personal workspace. They can create or join team workspaces and switch between them.",
  ],
  [
    "cloudflare",
    "Cloudflare sign-in",
    ["t306"],
    "Signing in with Cloudflare asks only to read the person's user details.",
  ],
];
const filters = ["All", "Open", "Landed"];
function sectionRow([id, title, ids, requirement], expanded) {
  const landed = ids.filter((key) => tasks[key][1]);
  return `<tr class="ledger-row"><th scope="row"><button class="ledger-disclosure" data-section="${id}" aria-expanded="${expanded}" aria-controls="details-${id}"><span aria-hidden="true">${expanded ? "⌄" : "›"}</span>${title}</button></th>
  <td><ul class="ledger-tasks">${ids.map((key) => `<li><code>${key}</code><span>${tasks[key][0]}</span></li>`).join("")}</ul></td>
  <td><span class="ledger-status ${landed.length === ids.length ? "done" : ""}">${landed.length === ids.length ? "Landed" : "Open"}</span></td>
  <td class="ledger-evidence">${landed.length} / ${ids.length}</td></tr>
  <tr class="ledger-detail" id="details-${id}" ${expanded ? "" : "hidden"}><td colspan="4"><div><section><small>Source requirement</small><p>${requirement}</p></section>
  <section><small>Commit evidence</small>${landed.length ? landed.map((key) => `<a href="https://github.com/benschac/prddd/commit/${tasks[key][1]}" target="_blank" rel="noreferrer" aria-label="Open commit ${tasks[key][1]} for ${key}">${key} · ${tasks[key][1]} ↗</a>`).join("") : "<p>Awaiting a landed commit.</p>"}</section></div></td></tr>`;
}
function render(filter, selected) {
  const rows = sections.filter(
    ([, , ids]) => filter === "All" || (filter === "Landed") === ids.every((key) => tasks[key][1]),
  );
  return `<header><small>Implementation ledger</small><h1>Hosted launch</h1><div class="ledger-toolbar"><div class="ledger-progress"><span>41 of 57 tasks done</span><progress value="41" max="57" aria-label="Hosted launch task completion"></progress></div>
  <div class="ledger-filters" role="group" aria-label="Filter sections">${filters.map((f) => `<button data-filter="${f}" aria-pressed="${f === filter}">${f}</button>`).join("")}</div></div></header>
  <table><caption>Selected spec sections · ${rows.length} of ${sections.length}</caption><thead><tr><th>Spec section</th><th>Implementation tasks</th><th>Status</th><th>Landed</th></tr></thead>
  <tbody>${rows.map((row) => sectionRow(row, selected === row[0])).join("")}</tbody></table>`;
}
export function ledger() {
  return `<main class="ledger" data-filter-by="All" data-selected="accounts">${render("All", "accounts")}</main>`;
}
document.addEventListener("click", (event) => {
  const button = event.target.closest(".ledger button");
  if (!button) return;
  const root = button.closest(".ledger");
  if (button.dataset.filter) root.dataset.filterBy = button.dataset.filter;
  if (button.dataset.section)
    root.dataset.selected =
      root.dataset.selected === button.dataset.section ? "" : button.dataset.section;
  const selector = button.dataset.section
    ? `[data-section="${button.dataset.section}"]`
    : `[data-filter="${button.dataset.filter}"]`;
  root.innerHTML = render(root.dataset.filterBy, root.dataset.selected);
  root.querySelector(selector)?.focus({ preventScroll: true });
});
