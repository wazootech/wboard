import { expect, spyOn, test } from "bun:test";
import { ConfigError } from "@/config/parse.ts";
import { cloudTerms } from "@/hosted/cloud-terms.ts";
import type { CloudDeps } from "@/hosted/cloud-start.ts";
import { showTerms } from "@/web/terms-route.ts";
import { type Actions, handleAction } from "@/web/actions.ts";
import { Said } from "@/core/scm/transient.ts";

const RUNTIME = "This promise was created by a request that has since ended";
const SHORT = "Could not read the terms. Click Start to try again.";
const ask = { runner: "cloud", task: "acme/app#7", harness: "m" };

/** failing is a cloud Start's needs where reading who pays throws `error`. */
const terms = (error: Error) =>
  cloudTerms(
    { session: { userId: 1, login: "ada" } } as CloudDeps,
    { list: () => Promise.reject(error), orgBindings: () => Promise.reject(error) } as never,
    ask,
  );

test("a card never says a runtime's own text, and still says what wboard wrote", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  expect(await terms(new TypeError(RUNTIME))).toEqual({ fix: SHORT });
  expect(logged).toHaveBeenCalledTimes(1);
  expect(await terms(new ConfigError("add wboard.yml"))).toEqual({ fix: "add wboard.yml" });

  const actions = { terms: () => Promise.reject(new TypeError(RUNTIME)) } as unknown as Actions;
  const url = "https://x.test/api/start-terms?runner=cloud&task=acme%2Fapp%237&harness=m";
  const response = await showTerms(new Request(url), actions);
  expect([response.status, await response.json()]).toEqual([502, { error: SHORT }]);
  expect(logged).toHaveBeenLastCalledWith("wboard terms:", new TypeError(RUNTIME));
  const init = {
    method: "POST",
    headers: { "x-wboard-token": "t", origin: "http://x.test", "content-type": "application/json" },
    body: JSON.stringify({ runner: "h1", task: "acme/app#7", harness: "m" }),
  };
  const start = (error: Error) => ({ token: "t", start: () => Promise.reject(error) }) as unknown as Actions;
  const answer = async (error: Error) =>
    (await handleAction(new Request("http://x.test/api/start", init), start(error)))!.json();
  expect(await answer(new TypeError(RUNTIME))).toEqual({ error: "Could not start. Try again in a minute." });
  expect(await answer(new Said("this host cannot run a role headless"))).toEqual({
    error: "this host cannot run a role headless",
  });
  logged.mockRestore();
});
