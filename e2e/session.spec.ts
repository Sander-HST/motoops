import { expect, test } from "@playwright/test";

async function signIn(
  page: import("@playwright/test").Page,
  subject = "browser_rider",
) {
  await page.goto("/garage");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Development user").fill(subject);
  await page
    .getByRole("button", { name: "Sign in with local mock user" })
    .click();
  await expect(page).toHaveURL(/\/$/);
}

test("requires login, sends the development identity, and renders GraphQL motorcycles", async ({
  page,
}) => {
  let requestHeaders: Record<string, string> | undefined;
  let requestBody: { operationName?: string; query?: string } | undefined;
  await page.route("**/graphql", async (route) => {
    requestHeaders = route.request().headers();
    requestBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        data: {
          motorcyclesList: [
            {
              id: "00000000-0000-4000-8000-000000000001",
              name: "Synthetic tourer",
            },
          ],
        },
      }),
    });
  });

  await signIn(page);
  await page.getByRole("link", { name: "My garage" }).click();

  await expect(page.getByRole("heading", { name: "My garage" })).toBeVisible();
  await expect(
    page.getByRole("list", { name: "Your motorcycles" }),
  ).toContainText("Synthetic tourer");
  expect(requestHeaders?.["x-dev-user"]).toBe("browser_rider");
  expect(requestBody?.operationName).toBe("MotorcyclesList");
  expect(requestBody?.query).toContain("motorcyclesList");
});

for (const status of [200, 401]) {
  test(`expires the browser session after an unauthenticated HTTP ${status} response`, async ({
    page,
  }) => {
    await page.route("**/graphql", async (route) => {
      await route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify({
          errors: [
            {
              message: "Authentication required",
              extensions: { code: "UNAUTHENTICATED" },
            },
          ],
        }),
      });
    });

    await signIn(page, "expired_rider");
    await page.getByRole("link", { name: "My garage" }).click();

    await expect(page.getByRole("alert")).toContainText(
      "Your session expired. Please sign in again.",
    );
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  });
}

test("shows retryable safe error messaging when GraphQL is unavailable", async ({
  page,
}) => {
  await page.route("**/graphql", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        errors: [
          {
            message: "Internal server error",
            extensions: { code: "INTERNAL_SERVER_ERROR" },
          },
        ],
      }),
    });
  });

  await signIn(page, "error_rider");
  await page.getByRole("link", { name: "My garage" }).click();

  await expect(page.getByRole("alert")).toContainText(
    "The service encountered an internal error.",
  );
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});
