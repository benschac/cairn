const sections = [
  {
    title: "Hosted launch",
    id: "prd.launch",
    lines: [
      "The first milestone uses the workspace, membership, private PRD rooms, discussion and live progress described here. The full hosted release adds the broader sharing, commercial and operational capabilities in Product priorities, in order. A person visits the hosted site, signs up, brings their PRDs and collaborators, discusses the work, follows progress and shares what they choose. Signup requires no checkout, Cloudflare account or deployment.",
    ],
    checks: [
      "Visiting the hosted site and signing up lands a person in their own workspace without entering payment details, a Cloudflare account or a deployment.",
    ],
  },
  {
    title: "Workspaces and PRDs",
    id: "prd.launch.workspaces",
    lines: [
      "Sign-up gives a person a personal workspace. They can create or join team workspaces and switch between them. A workspace owns its PRDs, membership, repository connections and subscription.",
      "A workspace holds multiple independent PRDs. People can create a PRD, import markdown, rename and edit it, find it in the workspace and export its markdown. A PRD without a spec, manifest, task or repository is a valid document with discussion and sharing available.",
      "Each PRD has a stable identity independent of its title, with its own sections, spec, tasks, comments, revisions and room. Local section/task names can repeat in other PRDs; routes and lookups include document and workspace context.",
      "The existing reader is the per-PRD view inside the workspace. Empty states explain how to add a first PRD and how to connect implementation when wanted. A customer's workspace never silently falls back to the bundled demo.",
      "Basic browser markdown editing is available at launch. A save names the revision it was based on; a stale save is refused with the current revision and the person's draft preserved, rather than overwriting another person's work.",
    ],
    checks: [
      'After signing up, a person sees their personal workspace, creates a team workspace named "Acme", and can switch between the two from the workspace switcher.',
      'Importing a markdown file as a new PRD called "Roadmap" shows it in the workspace\'s PRD list, where it can be renamed, edited, opened with comments and sharing available, and exported back to markdown without any spec, tasks or repository.',
      "When two people edit the same PRD and the second saves after the first, the second save is refused with a message showing the current revision, and their unsaved draft is still in the editor.",
    ],
  },
  {
    title: "Members, guests and agents",
    id: "prd.launch.membership",
    lines: [
      "Workspace members are regular collaborators. Invitations, acceptance, removal and simple owner/admin/member roles are available in the UI. Whole-PRD access distinguishes reading, commenting and editing; managing access and approving human gates require explicit authority.",
      "Guests are invited to named PRDs as viewers or commenters without becoming workspace members. A guest cannot browse other private PRDs or the workspace's private membership and activity merely because they have a document invitation.",
      "Private document access is explained by the sharing UI: which workspace members or invited people can read, comment or edit. An invitation is bound to its recipient and scope; knowing a private PRD's URL grants no access.",
      "Agents have separate identities attributable to a human, with scoped and revocable credentials. An agent's effective permissions cannot exceed its delegation or the delegating person's current access. Agent sessions are not automatically human seats, and agent credentials cannot approve human gates.",
      "Removing a membership, guest grant or agent delegation stops subsequent protected reads, writes and live updates, including on existing connections. Content already delivered cannot be recalled.",
    ],
    checks: [
      "An admin invites a colleague by email, the colleague accepts and appears in the workspace's member list with the member role, and removing them makes the workspace's private PRDs unavailable to them on their next action, including in a tab already open.",
      'A guest invited as a commenter on the PRD "Roadmap" can read and comment on it, but sees no other private PRDs, member list or activity of that workspace, and opening another private PRD\'s URL shows no access.',
      "An agent acting for a person can post progress to a PRD they can access, but its attempt to approve a human gate is refused, and after its credential is revoked its next update is rejected.",
    ],
  },
  {
    title: "Public and private PRDs",
    id: "prd.launch.sharing",
    lines: [
      "A private PRD is available only to authorized members and invited guests. It is excluded from public discovery, search indexes and unauthenticated previews.",
      "A public PRD has a stable signed-out reading URL, can be indexed by search engines, appears in public discovery/search and has a useful title and social preview. Public means public, not an unlisted secret link.",
      "Sharing applies to the whole PRD. Comments inherit its visibility; anchoring a comment to a section does not create a section-level access rule. Public reading does not permit anonymous edits or comments: contributions require sign-in and the relevant grant.",
      "A person with sharing authority can change visibility. Before making a document public, the UI explains which current document content, discussion and associated planning views will become public. Code, agent transcripts and private repository access are separate permissions and are not enabled by publishing the PRD.",
      "Public access covers the current shared document and discussion, not an automatic release of every historical draft. Revision history remains available to authorized collaborators. Old comment anchors do not allow public readers to fetch a private revision; the UI makes clear that comment text itself becomes public.",
      "Changing a PRD to private stops new anonymous reads and removes it from prddd's public discovery and caches. The UI explains that external copies and search-engine caches cannot be recalled immediately.",
      "Enforce visibility on the server for documents, comments, attachments, search, previews and live updates. Never deliver private data and rely on the browser to hide it.",
    ],
    checks: [
      "Signed out, opening a public PRD's URL shows the document and its comments with a proper title and social preview, and the PRD appears in public discovery; a private PRD's URL shows no content and it does not appear in discovery or search.",
      "Choosing to make a private PRD public first shows an explanation of which document content, discussion and planning views will become public and that code, agent transcripts and repository access stay private.",
      "Making a public PRD private again means a signed-out visitor reloading its URL no longer sees it, it is gone from public discovery, and the UI explains that external copies and search-engine caches cannot be recalled immediately.",
    ],
  },
  {
    title: "Comments and links",
    id: "prd.launch.discussion",
    lines: [
      "Authorized people and agents can create comment threads, reply and resolve discussions on a PRD, a spec or an identified section/passage. Every thread and reply has a stable link and authenticated author. The room stores the discussion durably.",
      "An anchor records the document, section or passage and the revision it refers to. If the text changes or disappears, preserve the discussion and identify the changed anchor; show its original context only to someone authorized to read that revision. An agent may resolve its own notes, but resolving a human's note is a human operation.",
      "PRDs can link to other PRDs and their sections. A link does not grant access. Links and backlinks expose a target's private title, excerpt or activity only to someone allowed to read it; public pages and search do not reveal private neighboring documents.",
      "Live comment and task-status updates are in scope independently of simultaneous text editing. Reconnecting reloads authoritative state without losing committed comments or duplicating progress events.",
    ],
    checks: [
      "A signed-in commenter selects a passage in a PRD section, starts a thread, a teammate replies and resolves it, and each comment has its own link that opens it showing its author.",
      "After the passage a comment was anchored to is edited, the thread is still shown with a note that its anchor changed, and its original text is visible only to people who can read that earlier revision.",
      "A public PRD that links to a private PRD shows public readers no title, excerpt or activity of the private one, while a member who can read both sees the link and its backlink.",
    ],
  },
];

const accounts = [
  "Accounts and workspaces",
  "t197",
  "ee78c9e7e57976772e4be491a5ad5d4735f899cb",
  "Sign people in and give each a personal workspace",
];
const policy = [
  "Policy",
  "t196",
  "7810852482f19d103ae7269fe75a53b8ea67519d",
  "Decide hosted access with the policy function",
];
const discussion = [
  "Discussion",
  "t214",
  "22f5174f08448b06df936ffc4a856884c9cd0405",
  "Store threads, replies and resolution in the room",
];
const traces = [accounts, accounts, policy, policy, discussion];
const traceSummaries = new Map([
  [accounts, "Better Auth handles sign-in and creates a personal workspace for each new account."],
  [
    policy,
    "A single policy function decides whether a principal can read, edit or manage a document.",
  ],
  [discussion, "Each document room persists its threads, versioned replies and resolution state."],
]);
const escape = (text) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const passage = (text) =>
  '<button class="r-passage" aria-description="Inspect implementation of this passage"><mark>' +
  escape(text) +
  "</mark></button>";
function article(i) {
  const section = sections[i];
  const lead = section.lines[0];
  const sentence =
    i === 0
      ? lead.slice(lead.indexOf("A person"), lead.indexOf(" Signup"))
      : lead.split(". ")[0] + ".";
  const start = lead.indexOf(sentence);
  return `<div class="r-label">Product requirement</div><h1>${section.title}</h1>
    <p>${escape(lead.slice(0, start))}</p><p>${passage(sentence)} ${escape(lead.slice(start + sentence.length))}</p>
    ${i === 0 ? "<h2>" + sections[1].title + "</h2>" : ""}
    <ul>${(i === 0 ? sections[1].lines.slice(0, 3) : section.lines.slice(1)).map((line) => "<li>" + escape(line) + "</li>").join("")}</ul>
    <details><summary>Acceptance criteria</summary><ul>${section.checks.map((check) => "<li>" + escape(check) + "</li>").join("")}</ul></details>`;
}
function margin(i) {
  const [spec, task, hash, subject] = traces[i];
  return `<div class="r-label">Linked implementation</div><details class="r-note"><summary>${spec}</summary><p>${traceSummaries.get(traces[i])}</p></details>
    <details class="r-evidence"><summary><b>${task}</b> <span>View commit</span></summary><p>${subject}</p><a href="https://github.com/benschac/prddd/commit/${hash}" target="_blank" rel="noreferrer">${hash.slice(0, 8)} ↗</a></details>`;
}
export function reader() {
  const i = Math.max(
    0,
    sections.findIndex(
      (section) => section.id === new URLSearchParams(location.search).get("section"),
    ),
  );
  return `<section class="reader"><div class="r-tools"><span class="r-progress"><i></i>Hosted launch <span>·</span> 41 of 57 tasks done</span><button class="r-share">Copy section link</button></div>
    <div class="r-layout"><nav aria-label="Document outline"><div class="r-label">Document</div><input class="r-search" aria-label="Find section or task" placeholder="Find section or task" type="search">
    ${sections.map((section, j) => `<button class="r-nav" data-section="${j}" aria-current="${j === i}">${section.title}</button>`).join("")}<p class="r-empty" hidden>No matching sections</p></nav>
    <article tabindex="-1">${article(i)}</article><aside aria-label="Linked implementation">${margin(i)}</aside></div></section>`;
}
document.addEventListener("input", (e) => {
  if (!e.target.matches(".reader .r-search")) return;
  const root = e.target.closest(".reader"),
    query = e.target.value.trim().toLowerCase();
  root
    .querySelectorAll(".r-nav")
    .forEach(
      (b, i) =>
        (b.hidden = !(sections[i].title + " " + traces[i].join(" ")).toLowerCase().includes(query)),
    );
  root.querySelector(".r-empty").hidden = !!root.querySelector(".r-nav:not([hidden])");
});
document.addEventListener("click", async (e) => {
  const root = e.target.closest(".reader");
  if (!root) return;
  const button = e.target.closest("button");
  if (!button) return;
  if (button.matches(".r-nav")) {
    const i = Number(button.dataset.section);
    root
      .querySelectorAll(".r-nav")
      .forEach((b) => b.setAttribute("aria-current", String(b === button)));
    root.querySelector("article").innerHTML = article(i);
    root.querySelector("aside").innerHTML = margin(i);
    root.querySelector(".r-share").textContent = "Copy section link";
    const url = new URL(location);
    url.searchParams.set("section", sections[i].id);
    history.replaceState(null, "", url);
    root.querySelector("article").focus({ preventScroll: true });
  } else if (button.matches(".r-passage")) {
    root.querySelector(".r-note").open = true;
    root.querySelector(".r-note summary").focus();
  } else if (button.matches(".r-share")) {
    try {
      await navigator.clipboard.writeText(location.href);
      button.textContent = "Link copied";
    } catch {
      window.prompt("Copy section link", location.href);
    }
  }
});
