# AWS Setup Guide for chr-armed

> Complete reference for deploying MikroTik RouterOS CHR on Amazon Web Services (EC2).
> For the quick path, see [README.md](README.md).

## Table of Contents

- [Account Setup](#account-setup)
- [AWS CLI Installation](#aws-cli-installation)
- [Credential Configuration](#credential-configuration)
- [Architecture: ARM64 vs x86](#architecture-arm64-vs-x86)
- [One-Time AWS Setup](#one-time-aws-setup)
- [Step-by-Step Deployment](#step-by-step-deployment)
- [How Provisioning Works](#how-provisioning-works)
- [Security Model](#security-model)
- [Instance Types and Cost](#instance-types-and-cost)
- [Known Gotchas](#known-gotchas)
- [What We Haven't Tested Yet](#what-we-havent-tested-yet)
- [References](#references)

## Account Setup

All IAM setup is done **once** as root/admin. After that, the IAM user needs no special privileges beyond its assigned policies.

### Create an AWS Account

1. Go to [aws.amazon.com](https://aws.amazon.com/) and create an account
2. Sign in to the [AWS Console](https://console.aws.amazon.com/) as root

### Root Setup (one-time, ~5 minutes)

Do all of this as root or an IAM admin. The IAM user never needs IAM permissions itself.

#### Step 1: Create the vmimport Service Role

AWS VM Import requires a service role named exactly `vmimport`. This is an AWS requirement — ImportSnapshot won't work without it.

Go to **IAM** → **Roles** → **Create role**:

1. **Trusted entity type**: Custom trust policy
2. **Trust policy** (paste this):
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "vmie.amazonaws.com" },
    "Action": "sts:AssumeRole",
    "Condition": { "StringEquals": { "sts:ExternalId": "vmimport" } }
  }]
}
```
3. **Role name**: `vmimport` (must be exactly this)
4. After creation, go to the role → **Add permissions** → **Create inline policy** → JSON:
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetBucketLocation", "s3:GetObject", "s3:ListBucket"],
      "Resource": ["arn:aws:s3:::chr-armed-*", "arn:aws:s3:::chr-armed-*/*"]
    },
    {
      "Effect": "Allow",
      "Action": ["ec2:ModifySnapshotAttribute", "ec2:CopySnapshot", "ec2:RegisterImage", "ec2:Describe*"],
      "Resource": "*"
    }
  ]
}
```

Or via CLI:
```bash
aws iam create-role --role-name vmimport --assume-role-policy-document file://vmimport-trust.json
aws iam put-role-policy --role-name vmimport --policy-name vmimport --policy-document file://vmimport-policy.json
```

> [!NOTE]
> The `chr-armed setup-aws` command will also print these exact policies if it detects the role is missing.

#### Step 2: Create IAM User

Go to **IAM** → **Users** → **Create user**:

1. **Name**: e.g., `chr-armed` or your username
2. **Create a group** (e.g., `VirtualMachineManagement`) and add the user to it
3. **Attach managed policies** to the group:

| Policy | Purpose |
|--------|---------|
| `AmazonEC2FullAccess` | Instances, images, security groups |
| `AmazonS3FullAccess` | Image upload to S3 |

4. **Add an inline policy** to the group for serial console access:

Go to **IAM** → **User groups** → your group → **Permissions** → **Add permissions** → **Create inline policy** → JSON:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": [
      "ec2-instance-connect:SendSSHPublicKey",
      "ec2-instance-connect:SendSerialConsoleSSHPublicKey"
    ],
    "Resource": "arn:aws:ec2:*:*:instance/*"
  }]
}
```

Name it `EC2SerialConsoleAccess`.

5. Create an **access key** for the user (select "Command Line Interface") and save the CSV

> [!IMPORTANT]
> The `ec2-instance-connect` service is a **separate IAM namespace** from `ec2`.
> `AmazonEC2FullAccess` does **not** cover serial console access.
> The inline policy above is required — without it, provisioning fails with
> `AccessDenied` on `SendSerialConsoleSSHPublicKey`.
>
> There is no AWS managed policy that covers `SendSerialConsoleSSHPublicKey`.
> The managed `EC2InstanceConnect` policy only covers `SendSSHPublicKey`
> (regular SSH, not serial console).

#### Step 3: Verify (as the IAM user)

```bash
aws configure   # enter the access key from step 2
chr-armed setup-aws --provider=aws
# Should show: ✓ vmimport IAM role exists / ✓ EC2 serial console access enabled
```

### Region Selection

Unlike OCI, AWS doesn't lock you to a home region. You can deploy in any region.
Use `--region=<region>` to override the default.

**Recommended regions for ARM64 (t4g):**

| Region | Graviton | Notes |
|--------|----------|-------|
| `us-east-1` | ✅ | Default, largest region, best availability |
| `us-west-2` | ✅ | Oregon, good capacity |
| `eu-west-1` | ✅ | Ireland |
| `ap-northeast-1` | ✅ | Tokyo |

All t4g (Graviton2) regions support ARM64. Unlike OCI, capacity is rarely an issue.

## AWS CLI Installation

The `aws` CLI is only needed for initial credential setup. chr-armed uses the AWS SDK v3 directly.

### macOS

```bash
brew install awscli
```

### Linux

```bash
curl "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o "awscliv2.zip"
unzip awscliv2.zip && sudo ./aws/install
```

### Verify

```bash
aws --version
# aws-cli/2.x.x ...
```

## Credential Configuration

### Quick Setup

```bash
aws configure
# AWS Access Key ID: (from your access key CSV)
# AWS Secret Access Key: (from your access key CSV)
# Default region name: us-east-1
# Default output format: json
```

This creates `~/.aws/credentials` and `~/.aws/config`.

### Manual Setup

If you prefer, create the files directly:

**~/.aws/credentials**
```ini
[default]
aws_access_key_id = AKIA...
aws_secret_access_key = ...
```

**~/.aws/config**
```ini
[default]
region = us-east-1
output = json
```

### Verify Credentials

```bash
aws sts get-caller-identity
# Should show your account ID and IAM user ARN
```

## Architecture: ARM64 vs x86

| Aspect | ARM64 | x86 |
|--------|-------|-----|
| **Instance type** | `t4g.small` minimum (Graviton2) | `t3.micro` (Intel/AMD) |
| **Cost** | ~$0.0168/hr (~$12/mo) | Free tier: 750 hrs/mo for 12 months |
| **KVM** | ✅ Nitro (KVM-based) | ✅ Nitro (KVM-based) |
| **Serial console** | ⚠️ No output after kernel boot | ✅ |
| **Network (ENA)** | ✅ via `extra-nic.npk` (injected at build) | ✅ bundled in base |
| **Storage (NVMe)** | ✅ | ✅ |
| **CHR image format** | RAW + extra-nic injected | RAW |
| **Boot mode** | UEFI | Legacy BIOS |
| **AMI architecture** | `arm64` | `x86_64` |
| **Status** | ✅ Working (Linux build required) | ✅ Working |

Both architectures use Nitro instances (KVM hypervisor), which is exactly what RouterOS CHR needs.

> [!NOTE]
> AWS accepts RAW disk images directly — no `qemu-img` conversion needed!
> This is simpler than OCI, which requires QCOW2 format.

## One-Time AWS Setup

After the root setup above, run as the IAM user:

```bash
chr-armed setup-aws --provider=aws
```

This verifies:
1. **vmimport role exists** — confirms the role created by root is in place
2. **Serial console enabled** — enables EC2 serial console at the account level

If the vmimport role is missing, it prints the exact JSON policies for your admin to create it.

## Step-by-Step Deployment

### 1. Convert (Download + Inject extra-nic)

**ARM64 (Graviton):**
```bash
make convert-aws CHR_VERSION=stable
# OR:
chr-armed convert stable --provider=aws --arch=arm64
# → Downloads RouterOS CHR raw image
# → Downloads extra-nic.npk (ENA driver package)
# → Injects extra-nic.npk into the ext4 rootfs partition (Linux only, needs sudo)
# RouterOS installs it automatically on first boot → ENA interface appears
```

> [!IMPORTANT]
> The extra-nic injection step **requires Linux** (uses `sudo qemu-nbd + mount`).
> On macOS it will warn and skip — the resulting image won't have ENA.
> Use GitHub Actions CI (ubuntu-latest) for production ARM64 builds.

**x86 (free tier):**
```bash
chr-armed convert stable --provider=aws --arch=x86
# No injection needed — x86 base package includes ENA (extra-nic bundled)
```

### 2. Upload to S3

```bash
chr-armed upload stable --provider=aws
# Creates S3 bucket: chr-armed-images-{region}-default
# Uploads the raw .img file
```

### 3. Import as AMI

```bash
chr-armed import stable --provider=aws
# ImportSnapshot: S3 → EBS snapshot (takes 5-15 minutes)
# RegisterImage: Creates AMI with correct architecture + boot mode
# Output: ami-xxxxxxxxxxxxxxxxx
```

Save the AMI ID:
```bash
export CHR_AMI_ID=ami-xxxxxxxxxxxxxxxxx
```

### 4. Setup Network

```bash
chr-armed setup-network --provider=aws
# Uses default VPC (no network creation needed!)
# Creates security group: chr-armed-sg (locked down, egress only)
```

### 5. Launch Instance

```bash
chr-armed launch stable --provider=aws
# Launches t3.micro (x86) in the locked-down security group
# Output: i-xxxxxxxxxxxxxxxxx
```

Save the instance ID:
```bash
export CHR_INSTANCE_ID=i-xxxxxxxxxxxxxxxxx
```

### 6. Provision (First-Boot Configuration)

```bash
chr-armed provision --ports=ssh,webfig --provider=aws
# Connects via EC2 serial console
# Sets up user, password, SSH key
# Opens requested ports in security group
```

### 7. Connect

```bash
chr-armed ssh --provider=aws
# SSH into the provisioned instance
```

## How Provisioning Works

The provisioning flow is identical to OCI — lock→boot→serial console→provision→open:

1. **Launch locked down** — Security group allows only egress (no public ingress)
2. **Connect via serial console** — EC2 Instance Connect pushes an ephemeral SSH key
3. **RouterOS first-boot** — Accept license, set admin password
4. **Create user** — New user with password + SSH key, disable admin
5. **Open ports** — Update security group with requested ingress rules

### EC2 Serial Console Details

- Works on all Nitro instances (t4g, t3 both qualify)
- SSH key pushed via `SendSerialConsoleSSHPublicKey` is **valid for 60 seconds only**
- Connection endpoint: `{instance-id}.port0@serial-console.ec2-instance-connect.{region}.aws`
- Same RouterOS prompt-detection approach as OCI (Login: → admin → Password: → license → change password)

## Security Model

Same security-first model as OCI:

1. **Locked at launch** — No inbound traffic allowed
2. **Provisioned via console** — Not over the network
3. **Ports opened after** — Only the explicitly requested ports
4. **admin disabled** — Default admin user is disabled after new user creation
5. **SSH key added** — Auto-detected from `~/.oci/oci_api_key.pem` or `~/.ssh/id_*`

### Port Presets

| Preset | Port | Protocol |
|--------|------|----------|
| `ssh` | 22 | TCP |
| `webfig` | 443 | TCP |
| `winbox` | 8291 | TCP |
| `api` | 8728 | TCP |

## Instance Types and Cost

### ARM64: t4g.small (minimum for ARM64)

- 2 vCPU (Graviton2), 2 GB RAM
- ~$0.0168/hr ≈ $12.26/month
- **Required for ARM64** — t4g.micro (1GB) doesn't have enough RAM for first-boot
- Nitro-based (KVM) — ideal for RouterOS CHR
- ⚠️ **No network** — ARM64 kernel lacks ENA driver (see above)

### ARM64: t4g.micro (does NOT work)

- 2 vCPU (Graviton2), 1 GB RAM
- ~$0.0084/hr ≈ $6.13/month
- ❌ **Shuts down immediately** — not enough RAM for ARM64 first-boot extraction

### x86: t3.micro

- 2 vCPU (Intel), 1 GB RAM
- **Free tier:** 750 hours/month for first 12 months
- ~$0.0104/hr after free tier
- Nitro-based (KVM)

> [!TIP]
> For testing, x86 with t3.micro on the free tier is completely free for 12 months.
> ARM64 t4g.micro is ~$6/month but provides true ARM64 KVM for CHR testing.

## Known Gotchas

### ARM64 on AWS — ENA Driver via extra-nic.npk

**Status as of April 2026: Solved.** The ENA driver is in `extra-nic.npk` — inject at build time.

**Root cause (for history):** The ARM64 CHR base package does NOT include the AWS ENA
driver. ENA (Elastic Network Adapter) is what all Graviton/Nitro instances use for
networking. Without it, RouterOS boots but sees zero network interfaces.

The catch-22: you need network to SCP the package in, but no network means no SCP.

**The fix:** `extra-nic.npk` (ARM64-only MikroTik package) contains `ena.ko` plus
25 other datacenter NIC drivers. Inject it directly into the ext4 rootfs partition of
the raw disk image at build time. RouterOS auto-installs packages found in `/` on first
boot.

```
Build step:
  chr-armed convert stable --provider=aws --arch=arm64
  → Downloads extra-nic-{version}-arm64.npk from download.mikrotik.com
  → qemu-nbd --connect=/dev/nbd0 chr-{ver}-arm64.img
  → mount /dev/nbd0p2 /tmp/chr-rootfs    (ext4 rootfs, partition 2)
  → cp extra-nic.npk /tmp/chr-rootfs/
  → umount + disconnect

First boot:
  RouterOS sees extra-nic-{ver}-arm64.npk in /
  Installs it automatically, reboots
  ENA interface appears: ether1 (or ether2 alongside primary)
```

> [!IMPORTANT]
> The injection step **requires Linux** (`sudo modprobe nbd`, `sudo qemu-nbd`, `sudo mount`).
> On macOS it warns and skips — use GitHub Actions CI (ubuntu-latest) for production images.
> The `make convert-aws` target and GitHub Actions workflow handle this correctly.

**Why x86 doesn't need this:** The x86 CHR base package bundles extra-nic drivers
inside `routeros.npk` at `bndl/extra-nic/`. They activate automatically.
**ARM64-only problem.** (See `mikropkl/Lab/extra-nic/NOTES.md` for full driver inventory.)

**Remaining limitation:** Serial console still shows no output after EFI stub
(no `console=ttyAMA0` in ARM64 kernel command line). First-boot provisioning
must rely on the instance reboot cycle and REST/SSH after ENA comes up.

**t4g.micro (1GB) still fails:** ARM64 first-boot extraction requires > 1GB RAM.
Use `t4g.small` (2GB) minimum.

### How We Verified This

The ARM64 investigation tested multiple hypotheses:

| Hypothesis | Test | Result |
|-----------|------|--------|
| Broken ARM64 image (empty rootfs) | Compared with x86 | ARM64 uses packed `var/pdb/system/image` — this is normal, not broken |
| Missing NVMe drivers | QEMU with NVMe storage | Boots fine ✅ — NVMe driver is in kernel |
| GICv3 incompatibility | QEMU with gic-version=3 | Boots fine ✅ |
| Import method corruption | dd-to-EBS vs import-snapshot | Same result — not import-related |
| Instance type (memory) | t4g.micro vs t4g.small | t4g.micro (1GB) fails, t4g.small (2GB) boots ✅ |
| Missing ENA driver | Kernel binary analysis | No `ena_com`, `ena_netdev` strings in ARM64 kernel |
| Serial console misconfigured | Connected to serial | Only EFI stub output visible, no RouterOS prompt |

**QEMU local test (definitive):**
```
$ qemu-system-aarch64 -M virt,gic-version=3 -cpu cortex-a72 -m 2048 \
    -bios edk2-aarch64-code.fd \
    -drive file=chr-7.22.1-arm64.img,format=raw,if=none,id=nvme0 \
    -device nvme,serial=deadbeef,drive=nvme0 \
    -device virtio-net-pci,netdev=net0 -netdev user,id=net0 \
    -nographic -serial mon:stdio

Starting... → Starting services... → MikroTik 7.22.1 (stable)
/interface print → ether1 (virtio-net) ✅
/system resource print → board-name: CHR QEMU QEMU Virtual Machine, arm64
```

On AWS, the same image boots (t4g.small stays "running") but with zero network interfaces because there's no ENA driver.

### vmimport Role is Created by Root

The `vmimport` service role is a one-time root/admin task, not something the IAM user
creates. If you see `setup-aws` report the role is missing, have your admin follow
the [Root Setup](#root-setup-one-time-5-minutes) steps. The command prints the exact
JSON policies needed.

### ImportSnapshot is Slow

The `import-snapshot` step can take 5–15 minutes. The CLI polls with a progress bar.
This is an AWS-side operation — nothing to optimize.

### Serial Console Key Expiry

The SSH key pushed for serial console access expires after 60 seconds.
The CLI handles this automatically — it pushes the key and connects immediately.
If the connection fails, re-run `provision`.

### Boot Mode Matters

- ARM64 AMIs must be registered with `--boot-mode uefi`
- x86 AMIs use `--boot-mode legacy-bios`
- The CLI handles this automatically based on `--arch`

### No $200 Free Credits for CHR

Unlike OCI's Always Free tier, AWS doesn't have a permanent free ARM64 option.
The t3.micro free tier (x86) is excellent for testing but limited to 12 months.

## What We Haven't Tested Yet

- **x86 serial console provisioning on AWS** — ✅ Verified working (March 2026)
- **Large image sizes** — S3 multipart upload for images > 5 GB
- **Multiple instances** — Security group sharing across instances
- **Cross-region deployment** — Different regions with `--region` flag

### Verified (April 2026)

| Step | ARM64 | x86 |
|------|-------|-----|
| S3 upload | ✅ | ✅ |
| ImportSnapshot → AMI | ✅ | ✅ `ami-0d5bdef59da5ba12c` |
| Launch instance | ⚠️ t4g.small boots, t4g.micro fails (OOM) | ✅ t3.micro stays running |
| Network connectivity | ✅ with extra-nic injected | ✅ |
| Serial console output | ❌ no output after EFI stub | ✅ |
| Serial console provision | ❌ blocked (no console output) | ✅ password + SSH key |
| SSH connect | ✅ (after extra-nic + REST/SSH setup) | ✅ key auth verified |
| extra-nic injection | ✅ Linux CI (ubuntu-latest) | n/a — not needed |

> [!NOTE]
> ARM64 serial console still dark after EFI stub — provision ARM64 via REST API
> after ENA comes up on first boot. Full end-to-end ARM64 provisioning flow
> needs serial console workaround or REST-based bootstrap (see BACKLOG.md).

## References

- [AWS VM Import/Export Guide](https://docs.aws.amazon.com/vm-import/latest/userguide/)
- [EC2 Serial Console](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-serial-console.html)
- [EC2 Instance Connect](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-connect-methods.html)
- [Graviton Getting Started](https://github.com/aws/aws-graviton-getting-started)
- [MikroTik CHR on AWS](https://help.mikrotik.com/docs/spaces/ROS/pages/18350234/Cloud+Hosted+Router) (official docs)
- [AWS Free Tier](https://aws.amazon.com/free/)
