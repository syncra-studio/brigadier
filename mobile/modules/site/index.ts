import { NativeModule, requireNativeModule } from "expo-modules-core";

/** The loopback proxy's connections, each carried over the link by JS (modules/site/ios/Proxy.swift) [D16]. */
declare class Site extends NativeModule<{
  /** The web view opened connection `cid` to the session's site on `port`. */
  open: (e: { cid: number; port: number }) => void;
  /** Bytes the web view sent on it, base64. */
  data: (e: { cid: number; b: string }) => void;
  /** The web view closed it. */
  close: (e: { cid: number }) => void;
}> {
  /** iOS 17 or later: the web view can go through the proxy. */
  supported(): boolean;
  /** The site's bytes for `cid`, base64; raw deflate when `packed`. */
  deliver(cid: number, b64: string, packed: boolean): void;
  /** The computer ended `cid`, or refused it. */
  end(cid: number): void;
}

export default requireNativeModule<Site>("Site");
