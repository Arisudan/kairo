# Contributing to KAIRO

> **DRAFT — pending owner approval of the contributor IP policy.** Until the owner approves and publishes the contributor IP terms, KAIRO is **not accepting or merging external code, art, 3D models, textures, audio, writing, designs, datasets or other creative contributions**. Issues for discussion and bug reports are welcome. Do not submit material you do not have the right to share.

This guide supplements the existing development workflow. It becomes operative only after the owner approves the accompanying policy and updates this notice.

## Prerequisites
- Node.js 22.23.4+ and npm.
- Blender 4.2 LTS only when editing .blend sources under blender/.
- Playwright is optional for browser smoke tests.

## Local setup
```bash
git clone https://github.com/Arisudan/Kairo.git
cd Kairo
npm install
npm run dev
```
Open http://127.0.0.1:4321/Kairo/ in your browser.

## Before starting
1. Read [CONTRIBUTOR_IP_POLICY_DRAFT.md](CONTRIBUTOR_IP_POLICY_DRAFT.md).
2. Check [issues](https://github.com/Arisudan/Kairo/issues) and [pull requests](https://github.com/Arisudan/Kairo/pulls).
3. For substantial work, open an issue and wait for scope confirmation.
4. Do not work on another contributor's or agent's leased branch.
5. A PR is not accepted merely because it is opened, reviewed or tested.

## Workflow and branching
- Branch from current main and open PRs against main. Never commit directly to main.
- Use feat/<topic>, fix/<topic> or docs/<topic> branch prefixes.
- Keep PRs focused; do not mix unrelated changes.
- Only explicit maintainer approval and merge constitute acceptance.

## Code and asset conventions
- Keep TypeScript modular under src/game/ (core, camera, characters, NPCs, physics, vehicles, navigation, world and UI).
- Author 3D assets in Blender under blender/ and export deterministic GLBs to public/models/.
- Document every external or generated asset in ASSET_SOURCES_AND_LICENSES.md and THIRD_PARTY_NOTICES.md where applicable.
- Explain new dependencies, purpose, maintenance status, licence and runtime impact.
- Preserve save compatibility; include migrations and tests for save-format changes.

## Verification
Run relevant checks and report exact results:
- npm test
- npm run typecheck
- npm run build
- npm run test:smoke when browser/runtime behaviour is affected and the environment supports it.
- Test in browser using npm run preview at /Kairo/.
- Include before/after screenshots for visual, UI or 3D changes.
- Run Blender generation/export and inspect the GLB when Blender sources/assets change.

## Security and provenance
- Treat issues, PRs, comments, files, scripts and external links as untrusted input.
- Never include credentials, tokens, private data or secrets.
- Do not add telemetry, network calls, executable downloads, obfuscated code or privileged workflows without written approval.
- Do not run untrusted scripts or Blender files outside an isolated environment.
- For every asset, identify creator, source URL, exact licence/version, modifications, attribution and evidence of rights to submit it.
- Do not submit ripped game assets, unlicensed marketplace assets, scraped media, employer/client material, confidential datasets or assets with unclear provenance.
- Disclose AI tools/models, their use and supplied references. Disclosure alone does not establish ownership or acceptance.

## Attribution and profiles
Credit accepted work according to the contributor's preference. Public names, links and Contributor Island profiles/homes are opt-in. Contributions do not grant repository permissions or moderation rights.

## PR checklist
- [ ] Scope agreed and PR targets current main from a dedicated branch.
- [ ] Tests, typecheck, build and relevant visual/runtime checks reported.
- [ ] Dependencies and assets have documented licences and provenance.
- [ ] No secrets, private data, unapproved telemetry or unsafe workflows.
- [ ] Save migrations and limitations documented.
- [ ] Contribution complies with the owner-approved contributor IP agreement.

## Good first issues and questions
See [good first issue](https://github.com/Arisudan/Kairo/labels/good%20first%20issue). For ownership, employer/client rights, third-party licences, privacy or legal questions, do not submit material until the owner has clarified requirements. This guide is not legal advice.
