# Release Guide

## Automated Release (Recommended)

```bash
pnpm version patch   # or minor / major
git push --follow-tags
```

`pnpm version` bumps `package.json`, commits the change, and creates an annotated tag (e.g. `v1.5.1`). `--follow-tags` pushes both the commit and the tag. The GitHub Actions workflow triggers on any `v*` tag and publishes the release automatically.

The release will contain:
- `bitspv-pay-offline-v<version>-<git-hash>.html` — standalone offline wallet, no server needed
- `bitspv-pay-offline-v<version>-<git-hash>.html.sha256` — integrity checksum

---

## Manual Release

Use this if you need to build locally or skip CI.

```bash
# 1. Bump version
pnpm version patch

# 2. Build offline bundle
pnpm build:offline
# Output: dist-offline/bitspv-pay-offline-v<version>-<hash>.html

# 3. Create GitHub Release
gh release create v<version> \
  dist-offline/bitspv-pay-offline-*.html \
  dist-offline/bitspv-pay-offline-*.html.sha256 \
  --title "v<version>"

# 4. Deploy PWA
pnpm ship:prod
```

---

## Verifying a Download

```bash
shasum -a 256 -c bitspv-pay-offline-v<version>-<hash>.html.sha256
```

---

## Reproducible Builds

The offline artifact is the thing users hash and pin, so the same commit must always produce the same bytes. `__BUILD_TIME__` is therefore **not** the wall clock:

1. `SOURCE_DATE_EPOCH` (seconds) if set — the [reproducible-builds](https://reproducible-builds.org/specs/source-date-epoch/) convention;
2. otherwise the **commit time of `HEAD`**;
3. wall clock only when git metadata is unavailable (e.g. building from a tarball).

To reproduce a published hash locally:

```bash
git checkout v<version>
pnpm install --frozen-lockfile
pnpm build:offline
shasum -a 256 dist-offline/bitspv-pay-offline-*.html
```

This matches the release asset byte for byte (verified across macOS and the CI Ubuntu runner). Two caveats:

- a build from a dirty working tree is **not** covered — the tree no longer equals the commit, and `build:offline` warns about it;
- the embedded SDK version comes from `node_modules`, so install with the lockfile.

The release workflow builds twice and diffs the hashes; a mismatch fails the release rather than shipping an unverifiable artifact.
