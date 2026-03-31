# Design Decisions

Record why decisions were made here. When you choose approach A over B, write it down with the reasoning — future agents need this to avoid re-litigating settled questions.

## Image Format: QCOW2 Only (Not VMDK, VHD, etc.)

Oracle Cloud requires QCOW2 for custom image import. MikroTik publishes raw images. The conversion is trivial (`qemu-img convert -f raw -O qcow2`). We publish QCOW2 to both Oracle and GitHub Releases since it's the most useful format for hypervisors that don't accept raw images. If other formats are needed later, `qemu-img` can convert from QCOW2 to anything.

## ARM64 Images Don't Need fat-chr Repackaging

Unlike x86_64 CHR (which has a proprietary boot partition requiring SeaBIOS chain-load or fat-chr FAT16 repackaging for UEFI), the ARM64 CHR image ships with a standard FAT16 EFI system partition. It's UEFI-bootable natively. We only need format conversion, not partition surgery.

## Makefile as Primary Orchestrator (Not package.json scripts)

Following mikropkl and netinstall patterns. Reasons:
- Make handles file-based dependency tracking natively (download cache, conversion outputs)
- GitHub Actions can call `make` targets directly
- Complex shell pipelines are more natural in Makefile than package.json
- Bun scripts are called _from_ Make for TypeScript logic (Oracle API, version resolution)

## Bun Over Node.js

Tikoci convention. Bun provides:
- Native TypeScript execution (no build step)
- `Bun.$` shell template literals for command execution
- `Bun.spawn()` for process management
- Fast test runner (`bun test`)
- Compatible with most npm packages

## Oracle Cloud CLI + TypeScript SDK

Use the OCI CLI (`oci`) for one-time setup operations (bucket creation, policy configuration) and Bun TypeScript scripts with direct OCI REST API calls for automated operations (upload, image import, instance management). The official `oci-sdk` npm package may or may not work under Bun — if it doesn't, sign requests manually using OCI's request signing spec (RSA-SHA256 over specific headers).

## Git Commit Messages as Agentic Memory

Agents working on this project should write detailed commit messages that summarize:
- What changed and why
- Any gotchas discovered
- Oracle Cloud behaviors learned
- Design decisions made during the session

Future agents reconstruct context from `git log` — the commit history is a primary knowledge store.
