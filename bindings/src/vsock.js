import bindings from "./bindings.js";
import {Server, adoptSocket} from "./sockets.js";

const native = bindings.vsock;

export const supported = native.supported;
export const CID_ANY = native.CID_ANY;
export const CID_HYPERVISOR = native.CID_HYPERVISOR;
export const CID_LOCAL = native.CID_LOCAL;
export const CID_HOST = native.CID_HOST;

export async function connect(cid, port) {
  return adoptSocket(await native.connect(cid, port));
}

export function listen(port, cid = CID_ANY) {
  return new Server(native.listen(cid, port), native.CONTROL_MESSAGE_SIZE);
}

export {Server};
