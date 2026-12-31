# TorqueTend user guide

TorqueTend's current garage lets you view the names of motorcycles associated
with your signed-in user. The browser currently supports **development mock
sign-in only**, not production sign-in. Use synthetic data for local
development.

## Open your garage

1. For a local setup, follow the [local development guide](local-development.md)
   to start the database, API and frontend with mock authentication.
2. Open the frontend URL printed by the development server. On the sign-in
   page, enter a synthetic **Development user**, such as `rider`, and select
   **Sign in with local mock user**. This name is not a credential.
3. From **Overview**, select **Explore your garage**, or select **My garage**
   in the main navigation.

The garage lists motorcycle names. If **Load more** appears, select it to see
the next page. Use **Overview** in the navigation to return to the overview,
or **Sign out** to end the local session.

## Loading and errors

- **Loading your motorcycles…** means the list is being requested.
- **No motorcycles yet** means the list is empty for the current user.
- If the list cannot be loaded, an error appears. Select **Try again** to retry;
  previously loaded names may remain visible.
- If your session expires, sign in again using a development user.
- If the page itself cannot load, select **Try again** on the error page.

## Not yet available in the browser

The garage currently displays a list; it does not offer controls to add or edit
motorcycles. **Maintenance** is a placeholder, not a way to record maintenance.
Production browser sign-in and deployment readiness have not been established.
