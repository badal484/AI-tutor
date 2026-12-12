# Mobile app (planned)

Reserved for the learner app, built with the **React Native CLI** (not Expo), as decided for this
project. It is not part of the scoring module and nothing here is built yet.

When it starts:

- `npx @react-native-community/cli init` inside this folder, TypeScript template.
- It talks to the same API as `apps/web`; shared request types can move to a `packages/` workspace.
- Recording on device: 16 kHz mono where the platform allows; the API converts anything else with ffmpeg.
