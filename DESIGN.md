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

## AWS SDK v3 Over CLI Wrapping

**Decision:** Use `@aws-sdk/client-ec2`, `client-s3`, `client-ec2-instance-connect`, `client-iam`, and `client-sts` packages instead of shelling out to `aws` CLI.

**Reasoning:**
- AWS SDK v3 is modular — only import clients you need
- Typed responses with proper interfaces
- Built-in retry, pagination, and error handling
- AWS credential chain works automatically (`~/.aws/credentials`, env vars, instance profile)
- No need to parse JSON CLI output

**Trade-off:** This adds ~104 npm packages as dependencies (compared to zero for OCI). The OCI path uses raw REST API with manual RSA-SHA256 signing. We accepted this asymmetry because:
1. AWS SDK v3 is well-maintained and widely used
2. AWS request signing (SigV4) is much more complex than OCI's RSA-SHA256
3. The AWS SDK works with Bun despite not being officially supported
4. Re-implementing SigV4 would be fragile and error-prone

## AWS Networking: extra-nic.npk Injection for ARM64 ENA Driver

**Problem:** ARM64 CHR on AWS Graviton (t4g) has zero network interfaces despite the instance booting successfully. All AWS Nitro instances use ENA (Elastic Network Adapter). The ARM64 CHR base `routeros.npk` does NOT include the ENA kernel module (`ena.ko`). Discovery: agent investigation of `extra-nic-7.22.1-arm64.npk` found it contains `ena.ko` alongside 25 other datacenter NIC drivers (Intel, Mellanox, Chelsio, etc.). See `mikropkl/Lab/extra-nic/NOTES.md`.

**Catch-22:** No network → can't SCP/upload the package → still no ENA → stuck.

**Why x86 doesn't have this problem:** x86 CHR bundles extra-nic drivers inside `routeros.npk` at `bndl/extra-nic/`. They auto-activate. ARM64 ships them separately — `extra-nic` is ARM64-only (x86 ignores the separate package).

**Rejected alternatives:**
- SCP after boot → requires network to do it (circular dependency)
- AWS EC2 user data → RouterOS doesn't read cloud metadata at all
- Helper EC2 instance to modify EBS volume → possible but complex two-instance dance
- Two-stage image (boot without ENA, somehow configure) → ENA is the only NIC on Graviton; there's no fallback

**Chosen approach:** Inject `extra-nic.npk` into the ext4 root filesystem of the raw disk image **at build time**, before upload to S3. RouterOS auto-installs any `.npk` file found in `/` on the next boot. This is the same mechanism as `scp ... admin@routeros:/` — just done offline into the image.

**Implementation:**
- `src/inject.ts`: `downloadExtraNic()` + `injectExtraNicIntoImage()` + `prepareExtraNic()`
- `src/convert.ts`: `ConvertOptions.injectExtraNic?: boolean` triggers injection after unzip
- `src/cli.ts`: Auto-enabled when `--provider=aws --arch=arm64`; escapable with `--no-inject-extra-nic`
- Injection uses `sudo qemu-nbd --connect=/dev/nbd0` + `sudo mount /dev/nbd0p2` (Linux only)
- macOS: warns and skips cleanly (build in CI for production ARM64 images)
- Idempotent: checks if file exists in rootfs before copying

**Build requirement caveat:** The injection step requires Linux with `qemu-nbd` and `sudo`. GitHub Actions (ubuntu-latest) satisfies this. macOS dev machines do not have `/dev/nbd*`. The build warns clearly and the image will lack ENA on macOS — acceptable for dev iteration, not acceptable for production.

## AWS Image Format: RAW (Not QCOW2)

AWS `ImportSnapshot` accepts RAW disk images directly. This means:
- **AWS path skips `qemu-img` entirely** — no QCOW2 conversion needed
- `convert.ts` gained a `format` option: `"raw"` for AWS, `"qcow2"` for OCI
- Fewer prerequisites for AWS-only users

## AWS Networking: Default VPC (Not Custom VPC)

Unlike OCI which requires creating a VCN + subnet + route table + internet gateway, AWS provides a default VPC in every region. We use the default VPC and just create a security group.

**Why not a custom VPC?** Simplicity. The default VPC has everything needed — public subnets, internet gateway, route tables. A custom VPC would add complexity without benefit for CHR use cases.

## AWS vmimport: Service Role Requirement

AWS VM Import requires an IAM role named exactly `vmimport` with a trust policy for `vmie.amazonaws.com`. This is a one-time setup but often requires account-admin privileges.

**Design choice:** The `setup-aws` command attempts to create the role. If IAM permissions are insufficient, it prints the exact JSON policies needed for manual creation by an admin. This handles both the "power user" and "restricted user" cases.

## AWS Graviton: CHR ARM64 Boot Incompatibility (Boot Loop)

**Finding (2026-04-12):** CHR ARM64 does NOT boot on AWS Graviton (t4g.small, Graviton2).

**Symptom:** EC2 instance enters an infinite boot loop. Console output (captured from `GetConsoleOutput`) shows the pattern repeated 6+ times before the 5-minute mark:
```
EFI stub: Booting Linux Kernel...
EFI stub: Generating empty DTB
EFI stub: Exiting boot services and installing virtual address map...
UEFI firmware (version  built at 09:00:00 on Nov  1 2018)   ← machine resets
EFI stub: Booting Linux Kernel...
```
No kernel output ever appears after the EFI stub handoff. Zero TCP responses on any port (22, 80, 8728) even after 20+ minutes.

**Root cause:** `EFI stub: Generating empty DTB` is the diagnostic signal. AWS Graviton Nitro provides ACPI tables (not a Device Tree/FDT) for hardware discovery. The CHR ARM64 Linux 5.6.3 kernel EFI stub generates an empty DTB when no FDT is supplied by UEFI firmware. If the kernel doesn't process ACPI tables correctly, it boots with no hardware knowledge → panics at earliest memory or CPU init → Nitro hypervisor resets the VM → UEFI loads again → repeat.

**This is a kernel-level incompatibility** between CHR ARM64 kernel 5.6.3 (compiled by MikroTik, 2020) and AWS Nitro/Graviton UEFI. The `extra-nic.npk` ENA question is entirely irrelevant — RouterOS never starts.

**Implication:** CHR ARM64 on AWS requires MikroTik to update the ARM64 kernel with proper AWS Nitro ACPI support. Not something we can fix in this project.

**What works:** CHR ARM64 boots on Oracle Cloud (Ampere A1.Flex / ARMv8.5 Neoverse N1) and under QEMU with EDK2 UEFI. Both provide FDT-based boot paths that the CHR kernel handles.

**Next diagnostic option (if needed):** Test CHR x86 on an AWS t3.small (x86 instance) to validate the test script/AWS infrastructure is sound, separate from the ARM64 kernel issue.

## Provider Flag: `--provider=oci|aws`

Rather than separate binaries or sub-commands (`chr-armed-oci`, `chr-armed-aws`), we use a `--provider` flag. Each command branches internally to OCI or AWS code paths. This keeps the CLI surface simple — same commands for both providers, just different backends.

**Default is `oci`** to maintain backward compatibility with existing users.



Agents working on this project should write detailed commit messages that summarize:
- What changed and why
- Any gotchas discovered
- Oracle Cloud behaviors learned
- Design decisions made during the session

Future agents reconstruct context from `git log` — the commit history is a primary knowledge store.
