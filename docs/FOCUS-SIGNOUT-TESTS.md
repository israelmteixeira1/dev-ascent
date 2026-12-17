# Focus sign-out regression tests

`apps/web/src/pages/focus-navigation.test.tsx` exercises a sign-out decision while a focus save is in flight. If the save succeeds and no work remains, the decision is cancelled (not accepted), the warning closes, and a fresh sign-out works. If the save fails, the warning remains actionable: staying preserves the uncertain save and only an explicit confirmation allows logout. The tests check the logout request count.

`apps/web/src/auth/session.test.tsx` checks that a current logout 401 expires the session and displays the warning, while a delayed 401 from a previous identity cannot expire the newly bound account. A non-401 failure still leaves the user signed in.

Run the web suite with `pnpm --filter @devascent/web test`; repository gates are `pnpm lint`, `pnpm typecheck`, and `pnpm format:check`. These tests use jsdom and mocked HTTP; they do not establish native browser navigation or backend behavior.
