# OCI CHR Provisioning — Copilot Skill

> Patterns and hard-won lessons for deploying MikroTik RouterOS CHR on Oracle Cloud Infrastructure via Bun/TypeScript. Covers both ARM64 (A1.Flex) and x86 (E2.1.Micro) shapes on the Always Free tier.

## When to Use This Skill

Use when: deploying RouterOS CHR on Oracle Cloud, automating OCI serial console access, writing OCI REST API request signing, handling RouterOS first-boot flow programmatically, debugging CHR boot or provisioning failures on OCI, or when the user mentions OCI CHR, Oracle Cloud RouterOS, serial console provisioning, or A1.Flex/E2.1.Micro CHR.

---

## OCI Serial Console — Critical Patterns

### Use `\r` Not `\r\n` for Serial Terminal Input

The single most important discovery in this project. When writing to a serial console via SSH PTY:

- **`\r` (CR only)** = Enter key. Use this.
- **`\r\n` (CRLF)** = TWO line endings. The `\r` submits input, then `\n` immediately submits again (empty). This silently breaks password change prompts — the first `\r` submits the new password, then `\n` auto-submits an empty "repeat" entry, causing "New passwords do not match!" in a loop.

This affects ALL serial console interaction, but is most destructive during the RouterOS forced password change flow where empty submissions trigger retry loops.

```typescript
// WRONG — sends two line endings
write(`${password}\r\n`);

// CORRECT — single CR is the Enter key on a serial PTY
write(`${password}\r`);
```

### Use Prompt Detection, Not Fixed Delays

Serial console timing is unpredictable (network latency, boot speed, console buffering). Fixed `sleep()` delays between commands are fragile. Instead:

1. Read stdout asynchronously into an accumulating buffer
2. Track match offset to search only NEW content (prevents re-matching old prompts)
3. `waitFor(pattern, timeout)` polls the buffer for expected prompt text
4. Only write to stdin after the expected prompt appears

```typescript
// Background reader accumulates stdout
let buffer = "";
let matchOffset = 0;
const reader = proc.stdout.getReader();
(async () => {
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) buffer += decoder.decode(value, { stream: true });
  }
})();

// Wait for prompt before sending response
async function waitFor(pattern: string, timeoutMs = 30_000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const idx = buffer.indexOf(pattern, matchOffset);
    if (idx >= 0) {
      matchOffset = idx + pattern.length;
      return true;
    }
    await Bun.sleep(500);
  }
  return false;
}
```

The `matchOffset` is critical — without it, `waitFor("new password>")` could re-match the first occurrence when searching for the "repeat" prompt.

### OCI SSH Console Requires `ssh-rsa`

OCI's serial console proxy uses `ssh-rsa` host keys, which modern OpenSSH (8.8+) disables by default. Add these options to **both** the outer SSH and the inner ProxyCommand SSH:

```
-o HostKeyAlgorithms=+ssh-rsa
-o PubkeyAcceptedAlgorithms=+ssh-rsa
-o StrictHostKeyChecking=no
-o UserKnownHostsFile=/dev/null
```

The connection string format is:
```
ssh -o ProxyCommand='ssh -W %h:%p -p 443 <conn-ocid>@instance-console.<region>.oci.oraclecloud.com' <instance-ocid>
```

Note: The target is just an OCID (no `@host`). Parse with regex, inject key options into both inner and outer commands.

### The `-tt` Flag Is Required

Serial console needs forced pseudo-terminal allocation. Use `ssh -tt ...` when spawning the SSH process. Also set `TERM=dumb` and clear `SSH_AUTH_SOCK` to prevent agent interference.

---

## RouterOS First-Boot Flow (7.x)

RouterOS 7.22+ has a mandatory interactive first-boot sequence. There is no cloud-init, no metadata service, and no way to inject configuration at image build time (without modifying the ext4 partition).

The exact prompt sequence:

1. `MikroTik Login:` → type `admin`
2. `Password:` → press Enter (empty password)
3. MikroTik ASCII art banner displayed
4. `Do you want to see the software license? [Y/n]:` → type `n`
5. `new password>` → type new password (**cannot skip, cannot use empty**)
6. `repeat new password>` → repeat password
7. `[admin@MikroTik] >` — CLI ready for commands

Key gotchas:
- Empty password on step 5 yields "same as old one" error
- Ctrl-C to skip password change is shown but unreliable via automated stdin
- After password change, the prompt format is `[admin@MikroTik] > `
- After `/system identity set`, prompt changes to `[admin@<new-name>] > `

---

## OCI REST API — Practical Patterns

### Request Signing (No SDK)

OCI's official SDK is Node.js-only and untested on Bun. Raw REST API signing works reliably:

- Sign: RSA-SHA256 over canonical headers (date, host, request-target, content-length, content-type, x-content-sha256)
- GET requests sign: `(request-target) date host`
- POST/PUT requests add: `content-length content-type x-content-sha256`
- Body hash: SHA-256 of request body, base64-encoded
- Load credentials from `~/.oci/config` (same format as `oci` CLI)

### Shape Handling (ARM64 vs x86)

| Architecture | Shape | Type | shapeConfig Required | Free Tier |
|-------------|-------|------|---------------------|-----------|
| ARM64 | VM.Standard.A1.Flex | Flexible | Yes (ocpus + memoryInGBs) | Up to 4 OCPUs / 24GB |
| x86 | VM.Standard.E2.1.Micro | Fixed | No (omit entirely) | 2 instances |

**Critical**: Fixed shapes (E2.1.Micro) reject the `shapeConfig` field in the launch request body. Only include it for shapes containing `.Flex` or `.Generic` in the name.

### ARM64 Capacity Issues

`Out of host capacity` is extremely common for A1.Flex in popular free-tier regions (us-sanjose-1, us-ashburn-1). This is a persistent issue:

- The error is HTTP 500 with `InternalError` or `Out of host capacity` in the message
- It's not a transient failure — capacity is genuinely exhausted
- Workarounds: try different availability domains, try off-peak hours, try less popular regions
- x86 E2.1.Micro is a reliable fallback for testing (same provisioning code works)

### Security List Lifecycle (Lock → Boot → Console → Open)

The secure provisioning pattern:

1. **Lock**: Set security list to no public ingress (egress only)
2. **Launch**: Boot instance — it has a public IP but no inbound access
3. **Console**: Connect via OCI serial console (private, bypasses network)
4. **Configure**: Set password, create user, add SSH key, set firewall
5. **Open**: Selectively open ports on the security list

This ensures RouterOS is never exposed with default `admin`/(empty) credentials.

### OCI Security List Propagation

After updating security list rules, allow 10-15 seconds before testing connectivity. Changes are not instant.

---

## Bun-Specific Patterns for OCI Work

### Large File Downloads

`Bun.write(path, Response)` hangs on files >20MB (as of Bun 1.3.x). Use `arrayBuffer()` first:

```typescript
// WRONG — hangs on large files
const resp = await fetch(url);
await Bun.write(path, resp);

// CORRECT
const resp = await fetch(url);
const buf = await resp.arrayBuffer();
await Bun.write(path, buf);
```

### Process Spawning for SSH

Use `Bun.spawn()` with `stdin: "pipe"` for interactive processes. Write with `proc.stdin.write(encoder.encode(text))`. Don't use `stdin: new Blob(...)` — it doesn't work for interactive sessions.

### Crypto

Use `Bun.CryptoHasher("sha256")` for body hashing. `Bun.sleep(ms)` for delays (returns a Promise, no wrapper needed).

---

## MikroTik Image Naming Convention

ARM64 and x86 zips have different internal file naming:

| Architecture | Zip URL | File inside zip |
|-------------|---------|-----------------|
| ARM64 | `chr-7.22.1-arm64.img.zip` | `chr-7.22.1-arm64.img` |
| x86 | `chr-7.22.1.img.zip` | `chr-7.22.1.img` (no arch suffix) |

The unzip step must handle this naming difference — rename x86 files to include `-x86` for consistency.

---

## OCI Account Setup Summary

Prerequisites:
- Oracle Cloud account (free tier works)
- `oci` CLI installed (`brew install oci-cli` on macOS)
- `oci setup config` — generates `~/.oci/config` + API key pair
- Upload public key fingerprint to OCI Console → User → API Keys
- SSH key pair in `~/.ssh/` (used for serial console connections)
- `qemu-img` installed (`brew install qemu` on macOS)

Region selection matters:
- ARM64 A1.Flex capacity varies widely by region
- us-sanjose-1: frequently out of capacity for ARM64
- x86 E2.1.Micro: generally available in all regions
- Cannot change home region after account creation

---

## What We Don't Know Yet

- Whether `/user ssh-keys add` works reliably via serial console for long SSH key strings (line buffering limits)
- Optimal retry strategy for A1.Flex capacity errors (exponential backoff? region hopping?)
- Whether OCI PARs (pre-authenticated requests) can enable cross-tenancy image sharing
- Whether the OCI image capabilities API can programmatically disable BIOS boot
- Performance characteristics of ARM64 CHR vs x86 on OCI (throughput, latency)
- Whether Oracle Cloud metadata service can be leveraged for RouterOS configuration
