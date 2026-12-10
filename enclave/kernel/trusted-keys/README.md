# Kernel release key

`gregkh.asc` is Greg Kroah-Hartman's public release-signing key:

`647F28654894E3BD457199BE38DBBDC86092693E`

Fetched from the kernel.org Web Key Directory for `gregkh@kernel.org` on
2026-11-24. Fingerprint checked against
[kernel.org's signature documentation](https://www.kernel.org/signature.html).
The build verifies the developer's detached signature over the uncompressed
source tar with Debian's `sqv`, in addition to BuildKit's SHA-256 checks.

Key updates, expiry/revocation status, and a change of release signer need
review when updating kernel pins. Do not fetch an arbitrary key named by an
untrusted signature automatically.
