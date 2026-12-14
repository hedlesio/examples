import { writeFile } from "node:fs/promises";
import { parseCommand } from "../src/cli.ts";
import { requiredEnv } from "../src/config.ts";
import { printJson, runExample } from "../src/runtime.ts";
import { exportWallet } from "../src/wallet-export.ts";

function admin(number: 1 | 2) {
  return {
    publicKey: requiredEnv(`ADMIN_${number}_API_PUBLIC_KEY`),
    privateKey: requiredEnv(`ADMIN_${number}_API_PRIVATE_KEY`),
  };
}

await runExample(async () => {
  const options = parseCommand({
    name: "export-wallet",
    description: "Test a two-admin wallet export directly with Turnkey. Use disposable test keys only.",
    options: {
      organizationId: { description: "Turnkey sub-organization ID", valueName: "id", required: true },
      walletId: { description: "Turnkey HD wallet ID", valueName: "id", required: true },
      targetPublicKey: {
        description: "Recovery recipient's uncompressed P-256 public key",
        valueName: "hex",
        required: true,
      },
      output: { description: "New file for the encrypted bundle", valueName: "path", required: true },
    },
  });
  if (!options) return;
  const { activityId, exportBundle } = await exportWallet(options, admin(1), admin(2));
  await writeFile(options.output, exportBundle, { mode: 0o600, flag: "wx" });
  printJson({ activityId, output: options.output });
});
