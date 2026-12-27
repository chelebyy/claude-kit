# Vendored protocol files

`supervisor_middleware.proto` and `extension.proto` are copied unchanged from the OpenShell repository
(`ai-openshell/openshell`, tag `v0.1.10`, commit `152c59d3178039e3fbb4a5595f9fff7216a6be92`, directory `proto/`).
They are licensed under Apache-2.0 (see the SPDX headers in each file and `LICENSE` in this folder).

SHA-256:

- `supervisor_middleware.proto`: `62716896a688dafce2b221624d6e603379226e09dfc78dfc3417f614d46cd559`
- `extension.proto`: `60f28ee9dc846d41152f4db7e82a439c78d024786efaceb464900d1d1ad129ad`

The service speaks the protocol of the installed OpenShell version. When OpenShell is upgraded, compare these files
with the new tag before running a measurement round.
