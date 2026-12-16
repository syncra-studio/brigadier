import { NativeModule, requireNativeModule } from "expo-modules-core";

/** Apple's price in the buyer's currency, and the time it pays for ("month"). */
export type Product = { price: string; period: string };
/** The running subscription as Apple signed it, for the relay to check, and when its paid time ends (unix s). */
export type Receipt = { jws: string; until: number };

declare class Purchase extends NativeModule<{
  /** A renewal, a refund, or a purchase finished elsewhere. */
  changed: () => void;
}> {
  /** Null when the App Store doesn't know the product. */
  product(): Promise<Product | null>;
  /** "pending": someone else (Ask to Buy) has to allow it first. */
  buy(): Promise<"bought" | "pending" | "cancelled">;
  /** Null without a running subscription. */
  receipt(): Promise<Receipt | null>;
  /** Asks the App Store again for what this Apple account owns. */
  restore(): Promise<void>;
}

export default requireNativeModule<Purchase>("Purchase");
