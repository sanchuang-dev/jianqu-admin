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

Additional APP-OPS-08 fixtures share package com.example.appops.rotation, minSdk 30, targetSdk 33, android:hasCode=false. V2-only version 101 uses the old test key, V3 version 102 uses its officially rotated successor (rotation minimum API 28), and V3.1 version 103 uses old key through API 32 and new key on API 33+. Generated using aapt2, apksigner rotate/sign from Build Tools 35.0.0 and disposable test keys; only signed APKs retained.

No production signing material is used. `inspectApk` delegates APK signature verification to official apksigner 35.0.0, metadata to AAPT2, and computes full-file SHA-256 before accepting a version.
