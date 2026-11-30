# Get started in a hosted workspace

Open your team's prddd site and choose one of the sign-in methods it offers. Your first sign-in creates a personal workspace. To work with colleagues, create a team workspace and switch to it before adding the team's PRDs.

## Bring in a PRD

Create a document and give it a title, or import a Markdown file. Open the PRD from the workspace directory. You can edit, discuss and export it before connecting a repository or generating a plan. Renaming the document preserves its address.

## Bring in a collaborator

Invite a workspace member to collaborate across the workspace. For someone who only needs this PRD, invite them from the document's sharing controls and choose whether they can read or comment. Ask the recipient to open the emailed invitation, sign in with the invited account and accept it. Once they accept, they can use the document address to return to the private PRD.

## Connect implementation

Copy the document address. From the Git checkout where you’ll implement this PRD, run `prd connect <address>`. If prompted, open the verification URL and enter the displayed code. The CLI confirms the connected document ID. It saves the mapping in `.cairn/connect.json` and creates missing local PRD and spec files from the hosted revisions.

See [Planning](/docs/planning/) to turn the requirements into a stack.
