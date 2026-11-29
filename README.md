# prddd

prddd turns a markdown PRD into a spec and a stack of branches for agents to
build. Each PRD section traces to its commits and the agent session that wrote
them. [VISION.md](VISION.md) says what prddd is for, and
[AGENTS.md](AGENTS.md) says how work on it is done and checked.

The project domain is [prddd.com](https://prddd.com). The current demo runs at
[prdtrace.com](https://prdtrace.com). From a checkout, run `pnpm prd --help`
to see the CLI commands.

## Contributing

[Reading prddd’s state machines](docs/state-machines.md) traces the planning, viewer and repository workflows to their transition rules.

Read [CONTRIBUTING.md](CONTRIBUTING.md). Contributors sign the
[Contributor License Agreement](CLA.md) once, from their first pull request.
Using prddd does not require a CLA.

## License

Copyright (c) 2026 Benjamin Schachter.

prddd is licensed under the Functional Source License, version 1.1, with
Apache 2.0 as its future license (SPDX: `FSL-1.1-ALv2`). The full text is in
[LICENSE](LICENSE). The source is public, but the FSL is not an open source
license: for two years it withholds one use, competing with prddd.

- **Commercial and internal use are permitted.** Individuals and companies may
  run, change and redistribute prddd for any purpose except a competing use,
  including inside a business on proprietary projects. Changing prddd does not
  oblige you to publish anything.
- **A competing use is not permitted.** You may not make prddd available to
  others in a commercial product or service that substitutes for prddd, that
  substitutes for another product or service the maintainer offered with it
  when that version of prddd was made available, such as a hosted prddd, or
  that offers the same or substantially similar functionality.
- **Each version becomes Apache 2.0.** Two years after a version is made
  available, you may use it under the Apache License, version 2.0, with no
  restriction on competing use.
- **Redistributing prddd keeps its terms.** A copy or a modified version you
  pass on comes with the license, or a link to it, and prddd's copyright
  notices.
- **What you build with prddd is yours.** prddd's license covers prddd's own
  code. The PRDs, specs, manifests, branches and code you write or generate
  with prddd are not put under the FSL because prddd helped make them. The FSL
  reaches your work only where it contains or is a modified version of prddd's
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
