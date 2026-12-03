# Hosted launch checklist

The release gates of `spec.hosted-launch.launch-acceptance`, walked by a person in a browser on staging
before each release. `launch.test.ts` and `isolation.test.ts` check the same flows over HTTP and
WebSocket in the Worker test pool; this list checks that the screens show what those answers say.

Use a staging stage deployed from the release candidate, with managed billing on its fixture or test
plans. Use new email addresses for every person below. Give each person their own browser profile or
browser, and keep one signed-out profile for the public checks: private windows of one profile share
cookies, and signing in as one person would replace another's session.

Record the run:

- Release candidate (commit SHA):
- Staging address:
- Date:
- Person who walked it:
- Result (every box checked, or the open items listed below):

## 1. A new user, two PRDs, no checkout

- [ ] Sign in with a magic link as a new user. No checkout or payment page appears.
- [ ] Create a team workspace. Its plan reads as the free plan.
- [ ] Write a first PRD in the editor, and import a second from a Markdown file.
- [ ] On each PRD: read it, edit it and save, export it as Markdown, and start a comment thread. No plan has been uploaded, and no screen asks for one.
- [ ] Invite a second person to the first PRD as a commenter.
- [ ] As the guest, from the invitation mail: accept, read the first PRD and comment on it. Saving an edit is refused.
- [ ] As the guest, open the second PRD's address, search for its title, and look in the PRD list and "Shared with you". None of them finds it.

## 2. Someone in another workspace

- [ ] Sign in as a person with their own workspace. Open each of the two PRDs' addresses: each gives "Not available", the same page an address that never existed gives.
- [ ] Search the PRD list and the public list for their titles: neither finds them.
- [ ] In a PRD of your own, link to one of them by its `doc:` address. The link shows as "No access", with no title or text from the PRD it points to.
- [ ] With the second person's browser open on the first PRD, remove their access. The open page stops updating and asks them to sign in or leaves the PRD.

## 3. A public PRD

- [ ] Make a PRD public, acknowledging the warning. It links to a private PRD and has an earlier revision.
- [ ] Signed out, in a private window: open the address. The title, the text and the discussion show. Paste the address in a chat tool or the social-card validator and check the title, description and image.
- [ ] Find it in the public PRD list at `/explore`, by title.
- [ ] The link to the private PRD shows as unavailable, with no title. No earlier revision, commit, session or transcript is anywhere on the page.
- [ ] Make the PRD private. In the same signed-out window, reload: "Not available". It is gone from `/explore`.

## 4. A new operator

Done by someone who has never deployed prddd, in their own Cloudflare account, following only
[the self-hosting guide](../../../docs/pages/12-self-hosting.md) and
[the backup guide](../../../docs/pages/13-backup-and-restore.md).

- [ ] Deploy a stage from a clean checkout, with billing `off`. Note every point where the guide was not enough:
- [ ] Take a backup from a deployment that holds PRDs, comments, revisions and a PRD with an approved gate, and restore it into the new, empty one.
- [ ] Sign in to the restored deployment. The PRD list shows the restored workspace's PRDs, and no marketing demo content.
- [ ] Open one PRD: its revision history, a comment thread with its anchor, and a gate approval are as they were.
- [ ] The workspace shows self-hosted entitlements and no limits.
- [ ] A second restore into this deployment is refused.

## Open items

List anything that did not pass, with the screen and what it showed.
