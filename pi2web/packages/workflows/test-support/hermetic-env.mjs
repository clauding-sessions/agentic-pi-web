// Imported first by every workflow test: the engine reads P2W_* settings from the
// environment (key, public URL, timeouts, the workflow switch), so a developer's or CI's
// own values must not change what a test sees. Tests that need one set it themselves.
import process from "node:process";

for (const name of Object.keys(process.env)) {
  if (name.startsWith("P2W_") || name.startsWith("PI_WEB_")) Reflect.deleteProperty(process.env, name);
}
