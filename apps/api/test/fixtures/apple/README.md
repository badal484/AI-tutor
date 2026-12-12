Test-only certificates shaped like Apple's App Store signing chain (root, intermediate with
1.2.840.113635.100.6.2.1, leaf with 1.2.840.113635.100.6.11.1), made with openssl for the billing
tests. `leaf.key` signs test payloads; the root and intermediate keys were deleted after signing.
None of this is trusted anywhere outside these tests. Production pins Apple Root CA - G3 through
APPLE_ROOT_CERTS.
