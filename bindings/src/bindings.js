import {join} from "node:path";
import {requireNapiLibrary} from "@chainsafe/zapi";

if (process.platform !== "linux") throw new Error("@lodestar/native-nitro supports Linux only");

const bindings = requireNapiLibrary(join(import.meta.dirname, ".."));

export default bindings;
