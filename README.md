# Cairn

Cairn turns a markdown PRD into a spec and a stack of branches for agents to
build. Each PRD section traces to its commits and the agent session that wrote
them. [VISION.md](VISION.md) says what Cairn is for, and
[AGENTS.md](AGENTS.md) says how work on it is done and checked.

Cairn is the working name. The product will be released as **prdddd**, at
[prdddd.com](https://prdddd.com). The demo runs at
[prdtrace.com](https://prdtrace.com) for now.

## Contributing

[Reading Cairn’s state machines](docs/state-machines.md) traces the planning, viewer and repository workflows to their transition rules.

Read [CONTRIBUTING.md](CONTRIBUTING.md). Contributors sign the
[Contributor License Agreement](CLA.md) once, from their first pull request.
Using Cairn does not require a CLA.

## License

Copyright (c) 2026 Benjamin Schachter.

Cairn is licensed under the GNU Affero General Public License, version 3 only
(SPDX: `AGPL-3.0-only`). The full text is in [LICENSE](LICENSE).

- **Commercial and internal use are permitted.** Individuals and companies may
  run Cairn for any purpose, including inside a business on proprietary
  projects, under the terms of the license. Running an unmodified Cairn does
  not oblige you to publish anything.
- **Sharing a modified Cairn shares its source.** If you distribute Cairn or a
  modified version, or let other people use a modified version over a network,
  the AGPL requires you to offer them the corresponding source under the same
  license (sections 4 to 6 and 13).
- **What you build with Cairn is yours.** Cairn's license covers Cairn's own
  code. The PRDs, specs, manifests, branches and code you write or generate
  with Cairn are not put under the AGPL because Cairn helped make them, and
  using Cairn to develop proprietary software does not, by itself, impose AGPL
  requirements on that software. The AGPL reaches your work only where it
  contains or is a modified version of Cairn's code.
- **Other licensing.** If the AGPL does not fit your use, for example to ship a
  modified Cairn inside a proprietary product or hosted service, an
  alternative commercial license may be available. Contact the maintainer,
  [benschac on GitHub](https://github.com/benschac).

Third-party code in this repository keeps its own license; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
[LICENSING.md](LICENSING.md) records the licensing plan, the audit and the
decisions still open. This summary is not legal advice and does not change the
license: [LICENSE](LICENSE) governs.
