/**
 * IPFS gateway URLs for Zenith. Storing content on IPFS is not implemented.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import type { StorageAdapter } from "../../core/types.ts";

const unsupported = (what: string) =>
  new Error(`IPFS: ${what} is not implemented; only gateway URLs of content already on IPFS are.`);

/**
 * Gateway URLs for content that is already on IPFS (`ipfs://<cid>`). Nothing here talks to an IPFS node or a pinning
 * service: storing, reading and unpinning throw. Before, an upload answered an invented CID and the content was lost.
 *
 * @param gatewayUrl - HTTP gateway URL for IPFS (e.g. "https://ipfs.io" or local gateway)
 */
export function createIPFSAdapter(gatewayUrl: string): StorageAdapter {
  return {
    upload: () => Promise.reject(unsupported("upload")),
    download: () => Promise.reject(unsupported("download")),
    delete: () => Promise.reject(unsupported("delete")),

    getSignedUrl: async (path: string, _expiresIn?: number): Promise<string> => {
      // Devuelve la ruta a través del Gateway HTTP público o privado
      const cid = path.replace("ipfs://", "");
      return `${gatewayUrl}/ipfs/${cid}`;
    },
  };
}

/**
 * @barrits-trait ZenithIPFSAdapter
 * @barrits-summary ZenithIPFSAdapter
 * @barrits-provides ipfs_deleteFile, ipfs_download, ipfs_getSignedUrl, injectIPFSPlugin, ipfs_upload
 * @barrits-consumes
 * @barrits-state ipfs_plugin
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const IPFSStorageTrait = createTraitDescriptor({
  name: "ZenithIPFSAdapter",
  provides: [
    "ipfs_deleteFile",
    "ipfs_download",
    "ipfs_getSignedUrl",
    "injectIPFSPlugin",
    "ipfs_upload",
  ],
  consumes: [],
  state: ["ipfs_plugin"],
  runtimes: ["deno"],
  create: (_deps) => {
    let adapter: StorageAdapter | null = null;
    return {
      injectIPFSPlugin: (plugin: StorageAdapter) => {
        adapter = plugin;
        console.log("[ZenithIPFS] Decentralized Storage Plugin Injected");
      },
      ipfs_upload: (path: string, data: Uint8Array, contentType: string) =>
        adapter!.upload(path, data, contentType),
      ipfs_download: (path: string) => adapter!.download(path),
      ipfs_deleteFile: (path: string) => adapter!.delete(path),
      ipfs_getSignedUrl: (path: string, expiresIn?: number) =>
        adapter!.getSignedUrl(path, expiresIn),
    };
  },
});
