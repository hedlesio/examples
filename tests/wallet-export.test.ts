import { expect, test } from "bun:test";
import { decodeStamp, generateKeyPair, verifyStamp } from "../src/stamper.ts";
import { exportWallet } from "../src/wallet-export.ts";

const [a, b] = await Promise.all([generateKeyPair(), generateKeyPair()]);
const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const targetPublicKey = Buffer.from(await crypto.subtle.exportKey("raw", keys.publicKey)).toString("hex");
const target = { organizationId: "org", walletId: "wallet", targetPublicKey };

function scenario(change = "") {
  const calls: string[] = [];
  const send = async (url: string, init: RequestInit) => {
    const body = String(init.body);
    const stamp = new Headers(init.headers).get("X-Stamp") ?? "";
    expect(await verifyStamp(stamp, body)).toBe(true);
    expect(init.redirect).toBe("error");
    const key = decodeStamp(stamp).publicKey;
    const userId = key === a.publicKey ? "a" : "b";
    const path = url.replace("https://api.turnkey.com/public/v1/", "");
    calls.push(path);
    const data = JSON.parse(body);
    expect(data.organizationId).toBe("org");
    const intent = { walletId: "wallet", targetPublicKey };
    const vote = (userId: string) => ({ userId, selection: "VOTE_SELECTION_APPROVED" });
    const activity = {
      id: "export",
      organizationId: "org",
      fingerprint: "fingerprint",
      type: "ACTIVITY_TYPE_EXPORT_WALLET",
      intent: { exportWalletIntent: intent },
      votes: [vote("a")],
      status: "ACTIVITY_STATUS_CONSENSUS_NEEDED",
    };
    switch (path) {
      case "query/whoami":
        return Response.json({ organizationId: "org", userId: change === "same" ? "a" : userId });
      case "submit/export_wallet":
        expect(userId).toBe("a");
        expect(data.parameters).toEqual(intent);
        if (change === "early") activity.status = "ACTIVITY_STATUS_COMPLETED";
        break;
      case "query/get_activity":
        expect(userId).toBe("b");
        expect(data.activityId).toBe("export");
        if (change === "recipient") intent.targetPublicKey = "different";
        if (change === "wallet") intent.walletId = "different";
        if (change === "fingerprint") activity.fingerprint = "different";
        break;
      case "submit/approve_activity":
        expect(userId).toBe("b");
        expect(data.parameters).toEqual({ fingerprint: "fingerprint" });
        activity.votes.push(vote(change === "third" ? "third" : "b"));
        if (change !== "pending") activity.status = "ACTIVITY_STATUS_COMPLETED";
        return Response.json({
          activity: {
            ...activity,
            result: { exportWalletResult: { walletId: "wallet", exportBundle: "encrypted" } },
          },
        });
      default:
        throw new Error("Unexpected URL");
    }
    return Response.json({ activity });
  };
  return { calls, run: () => exportWallet(target, a, b, send) };
}

test("two API users approve the same export directly with Turnkey", async () => {
  const { run, calls } = scenario();
  expect(await run()).toEqual({ activityId: "export", exportBundle: "encrypted" });
  expect(calls).toEqual([
    "query/whoami",
    "query/whoami",
    "submit/export_wallet",
    "query/get_activity",
    "submit/approve_activity",
  ]);
});
for (const change of ["same", "early", "wallet", "recipient", "fingerprint", "pending", "third"]) {
  test(`rejects unsafe export: ${change}`, async () => {
    const { run, calls } = scenario(change);
    await expect(run()).rejects.toThrow();
    if (change === "same") expect(calls).not.toContain("submit/export_wallet");
    if (!["pending", "third"].includes(change)) expect(calls).not.toContain("submit/approve_activity");
  });
}
