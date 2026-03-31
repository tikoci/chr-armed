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

## Raw OCI REST API Over Official SDK

Decided after discovering the official `oci-sdk` npm package is Node.js-only and untested on Bun. Our approach: sign requests manually using OCI's RSA-SHA256 request signing spec. This gives us:
- Zero npm dependencies for Oracle API calls
- Full control over request construction (important for multipart uploads)
- Guaranteed Bun compatibility
- Same credential format as `oci` CLI (`~/.oci/config`)

The `auth.ts` module implements the full signing spec: canonical header construction, RSA-SHA256 signature, body SHA-256 hashing for POST/PUT.

## Security List Lifecycle: Lock → Boot → Console → Open

**Problem:** RouterOS boots with `admin`/(empty password) and no way to inject config at image build time. If the instance has a public IP from the start, it's exposed.

**Rejected alternatives:**
- Pre-configure the image by modifying the ext4 partition → fragile, version-dependent, requires Linux mount tools
- Use Oracle Cloud metadata → RouterOS doesn't read cloud metadata
- Boot with no public IP, add it after provisioning → OCI assigns public IP at launch, not after

**Chosen approach:** Boot with public IP but no inbound security rules. Use OCI serial console (private SSH tunnel) to configure RouterOS. Then open security list rules.

## Serial Console: `\r` Not `\r\n` (Hard-Won Lesson)

**Problem:** Password change during first-boot failed repeatedly with "New passwords do not match!" even though we were sending the correct password.

**Root cause:** `\r\n` on a serial console PTY is TWO line endings. `\r` submits the password, then `\n` immediately submits an empty entry to the next prompt (repeat password). The passwords don't match because the repeat is empty.

**Fix:** Use `\r` only for all serial console input. This is what the Enter key actually sends on a real terminal.

**Debugging took 3 test iterations** (each requiring full instance lifecycle: launch → boot → console → test → terminate). The symptom was confusing — the console output showed doubled prompts and star-masked passwords that didn't match expectations.

See commit `6f23295` for the full fix.

## Serial Console: Prompt Detection Over Fixed Delays

**Problem:** First attempt used `sleep(N)` between commands. Console timing is unpredictable — boot speed, network latency, terminal buffering all vary. Passwords got typed before prompts appeared.

**Chosen approach:** Read stdout asynchronously into an accumulating buffer. `waitFor(pattern)` searches only NEW buffer content (offset tracking prevents re-matching old prompts). Only write to stdin after the expected prompt is detected.

**Key detail:** The `matchOffset` variable is critical. Without it, `waitFor("new password>")` would match the first occurrence when later searching for `"repeat new password>"` (since the latter contains the former as a substring in the buffer).

## x86 Support: Same Pipeline, Different Shape

We added x86 support to unblock testing while ARM64 capacity is unavailable. The code is architecture-agnostic by design:

- `--arch=x86|arm64` flag in CLI
- Shape selection: `A1.Flex` for arm64, `E2.1.Micro` for x86
- shapeConfig: included for Flex, omitted for fixed shapes
- Download URL: arch-specific (MikroTik uses different naming)
- Provisioning: identical flow regardless of architecture

This wasn't originally planned but proved valuable — all the serial console, security, and provisioning code was developed and debugged on x86.

## Git Commit Messages as Agentic Memory

Agents working on this project should write detailed commit messages that summarize:
- What changed and why
- Any gotchas discovered
- Oracle Cloud behaviors learned
- Design decisions made during the session

Future agents reconstruct context from `git log` — the commit history is a primary knowledge store.
