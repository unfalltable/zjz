export const paymentProviders = ["stripe", "paypal", "airwallex"] as const;
export type PaymentProviderId = (typeof paymentProviders)[number];
export const merchantTypes = ["undecided", "us_individual", "us_company"] as const;
export const onboardingStages = ["not_started", "submitted", "approved"] as const;
export type PaymentSettings = {
  merchantType: (typeof merchantTypes)[number];
  preferredProvider: PaymentProviderId;
  stripeLiveEnabled?: boolean;
  waffoLiveEnabled?: boolean;
  channels: Record<PaymentProviderId, {
    sandboxEnabled: boolean;
    onboarding: (typeof onboardingStages)[number];
  }>;
};
export type SandboxState = "creating" | "waiting" | "passed" | "closed";
export type PaymentWorkspace = {
  version: number;
  settings: PaymentSettings;
  returnOriginReady: boolean;
  liveStatus?: {
    waffo: { available: boolean };
    stripe: { available: boolean };
  };
  providers: Record<PaymentProviderId, {
    configured: boolean;
    test: { state: SandboxState; updatedAt: string } | null;
  }>;
};
