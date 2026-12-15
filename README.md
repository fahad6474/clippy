# Reelo

Reelo is a private, Loom-style screen recorder: record with auto-zoom, cursor
effects, backgrounds and captions, then share a link. It is run for a small group
of friends, not as a commercial service.

## Built on Recordly

Reelo is a fork of [Recordly](https://github.com/webadderallorg/Recordly) by
webadderall, which is itself a fork of OpenScreen. The desktop recorder and editor
are Recordly's work and are licensed under the **GNU AGPL-3.0** (see
[LICENSE.md](LICENSE.md)). The share/viewer service in `services/recordly-share`
is adapted from Voom (MIT), Copyright (c) 2026 Aritro Paul; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Reelo is not affiliated with or endorsed by Recordly. The original README is kept
at [docs/upstream-recordly-README.md](docs/upstream-recordly-README.md).

## Source code

Because Reelo runs as a network service, the complete corresponding source for
the running version is available to every user in this repository:
https://github.com/fahad6474/clippy

## Status

Work in progress. Current plan: desktop app + self-hosted share service on
Cloudflare (Workers, R2, D1) with Supabase sign-in, then a browser extension and
web recorder.
