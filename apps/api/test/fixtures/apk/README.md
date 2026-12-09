# Isolated APK fixtures

Small APKs built with Android SDK build-tools 35.0.0 (`aapt2` + `apksigner`) and Java 17 on 2026-12-09 for APP-OPS-03 tests. Package/version/split/testOnly/native-ABI and signer differences are intentional. Both signing keys were isolated test keys and are not committed or used outside these fixtures.

- `valid-third-party.apk`: `com.example.appops`, versionCode 101, versionName 1.0.1, minSdk 30, no native ABI.
- `valid-third-party-v2.apk`: versionCode 102 with `lib/arm64-v8a/libfixture.so`.
- `lower-version.apk`: versionCode 100 for downgrade rejection.
- `different-signer.apk`: versionCode 103 signed by another test key.
- `test-only.apk`, `split.apk`: unsupported manifest shapes.
- `wrong-package.apk`: `com.example.other`.
- `launcher-trusted.apk` / `launcher-untrusted.apk`: TEST Launcher package with trusted/untrusted test signers.
- `broken.apk`: truncated ZIP.

No production signing material is used. `inspectApk` delegates APK signature verification and lineage detection to official apksigner 35.0.0, metadata to AAPT2, and computes full-file SHA-256 before accepting a version.
