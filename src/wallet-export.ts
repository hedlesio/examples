import { createStamper } from "./stamper.ts";
import type { ApiKeyCredentials } from "./types.ts";

type Send = (url: string, init: RequestInit) => Promise<Response>;

interface Target {
  organizationId: string;
  walletId: string;
  targetPublicKey: string;
}

interface Activity {
  id: string;
  fingerprint: string;
  organizationId: string;
  type: string;
  status: string;
  intent: { exportWalletIntent?: Pick<Target, "walletId" | "targetPublicKey"> };
  votes: { userId: string; selection: string }[];
  result?: { exportWalletResult?: { walletId: string; exportBundle: string } };
}

const exportType = "ACTIVITY_TYPE_EXPORT_WALLET";
const waiting = "ACTIVITY_STATUS_CONSENSUS_NEEDED";

function adminClient(organizationId: string, credentials: ApiKeyCredentials, send: Send) {
  const signer = createStamper(credentials);
  return async function post<T>(path: string, fields: object): Promise<T> {
    const body = JSON.stringify({ organizationId, ...fields });
    const stamp = await signer.stamp(body);
    const response = await send(`https://api.turnkey.com/public/v1/${path}`, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json", [stamp.stampHeaderName]: stamp.stampHeaderValue },
      body,
    });
    if (!response.ok) throw new Error(`Turnkey ${path} failed (HTTP ${response.status})`);
    return response.json();
  };
}

function checkActivity(activity: Activity, target: Target, expected: Activity, users: string[]) {
  const intent = activity.intent.exportWalletIntent;
  if (
    !activity.id ||
    !activity.fingerprint ||
    activity.type !== exportType ||
    activity.organizationId !== target.organizationId ||
    activity.id !== expected.id ||
    activity.fingerprint !== expected.fingerprint ||
    intent?.walletId !== target.walletId ||
    intent.targetPublicKey !== target.targetPublicKey
  )
    throw new Error("Export request mismatch");
  if (
    activity.votes.length !== users.length ||
    !users.every((id) =>
      activity.votes.some((vote) => vote.userId === id && vote.selection === "VOTE_SELECTION_APPROVED"),
    )
  )
    throw new Error("Unexpected export votes");
}

export async function exportWallet(
  target: Target,
  first: ApiKeyCredentials,
  second: ApiKeyCredentials,
  send: Send = fetch,
) {
  const { organizationId, walletId, targetPublicKey } = target;
  if (!organizationId || !walletId || !/^04[0-9a-f]{128}$/i.test(targetPublicKey))
    throw new Error("Provide organization, wallet and uncompressed P-256 recipient key");
  await crypto.subtle.importKey(
    "raw",
    Buffer.from(targetPublicKey, "hex"),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const a = adminClient(organizationId, first, send);
  const b = adminClient(organizationId, second, send);
  type Identity = { userId: string; organizationId: string };
  const [one, two] = await Promise.all([a<Identity>("query/whoami", {}), b<Identity>("query/whoami", {})]);
  if (
    !one.userId ||
    !two.userId ||
    one.userId === two.userId ||
    one.organizationId !== organizationId ||
    two.organizationId !== organizationId
  )
    throw new Error("Two distinct users in the requested organization are required");

  type Reply = { activity: Activity };
  const { activity: request } = await a<Reply>("submit/export_wallet", {
    type: exportType,
    timestampMs: String(Date.now()),
    parameters: { walletId, targetPublicKey },
  });
  if (request.status !== waiting || request.result?.exportWalletResult)
    throw new Error("Expected a pending two-admin export. Check the wallet policy immediately.");
  checkActivity(request, target, request, [one.userId]);
  const { activity: review } = await b<Reply>("query/get_activity", { activityId: request.id });
  checkActivity(review, target, request, [one.userId]);
  if (review.status !== waiting || review.result?.exportWalletResult)
    throw new Error("Export is no longer pending");
  const { activity: done } = await b<Reply>("submit/approve_activity", {
    type: "ACTIVITY_TYPE_APPROVE_ACTIVITY",
    timestampMs: String(Date.now()),
    parameters: { fingerprint: review.fingerprint },
  });
  if (done.status !== "ACTIVITY_STATUS_COMPLETED")
    throw new Error(`Export ${request.id} did not complete. Check the two-admin policy.`);
  checkActivity(done, target, request, [one.userId, two.userId]);
  const result = done.result?.exportWalletResult;
  if (result?.walletId !== walletId || !result.exportBundle)
    throw new Error("Missing or mismatched encrypted export");
  return { activityId: done.id, exportBundle: result.exportBundle };
}
