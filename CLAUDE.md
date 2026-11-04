# Agent notes

- Read SPEC.md first. Do the Spikes section first and write the results into SPEC.md.
- Herdr API: ~/.config/herdr-app/AGENTS.md, herdr.d.ts, gpui-kit.d.ts. Use the herdr-mod skill for the mod.
- Zero runtime dependencies (Node 20+). Tests with node:test.
- Test only with scratch repos in /tmp and demo spaces. Clean up remote scratch folders and spaces.
- Never hand off a real space, push to origin, or close the user's spaces without asking.
