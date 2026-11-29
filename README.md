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

Cairn is licensed under the Functional Source License, version 1.1, with
Apache 2.0 as its future license (SPDX: `FSL-1.1-ALv2`). The full text is in
[LICENSE](LICENSE). The source is public, but the FSL is not an open source
license: for two years it withholds one use, competing with Cairn.

- **Commercial and internal use are permitted.** Individuals and companies may
  run, change and redistribute Cairn for any purpose except a competing use,
  including inside a business on proprietary projects. Changing Cairn does not
  oblige you to publish anything.
- **A competing use is not permitted.** You may not make Cairn available to
  others in a commercial product or service that substitutes for Cairn, that
  substitutes for another product or service the maintainer offered with it
  when that version of Cairn was made available, such as a hosted prdddd, or
  that offers the same or substantially similar functionality.
- **Each version becomes Apache 2.0.** Two years after a version is made
  available, you may use it under the Apache License, version 2.0, with no
  restriction on competing use.
- **Redistributing Cairn keeps its terms.** A copy or a modified version you
  pass on comes with the license, or a link to it, and Cairn's copyright
  notices.
- **What you build with Cairn is yours.** Cairn's license covers Cairn's own
  code. The PRDs, specs, manifests, branches and code you write or generate
  with Cairn are not put under the FSL because Cairn helped make them. The FSL
  reaches your work only where it contains or is a modified version of Cairn's
  code.
- **Other licensing.** If the FSL does not fit your use, for example a
  competing product or hosted service, a commercial license may be available.
  Contact the maintainer, [benschac on GitHub](https://github.com/benschac).
- **Earlier versions.** The versions published from 2026-11-25 until this
  license took effect on 2026-11-29 were offered under `AGPL-3.0-only`. Copies
  of those versions stay available under it; later versions are not offered under
  the AGPL.

Third-party code in this repository keeps its own license; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
[LICENSING.md](LICENSING.md) records the licensing plan, the audit and the
decisions still open. This summary is not legal advice and does not change the
license: [LICENSE](LICENSE) governs.
