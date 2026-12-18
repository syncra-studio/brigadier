// Passkeys on every page, and in a frame its page lets use them (browserHost.ts lets it into subframes): Electron has no
// chooser of its own, so the page's `navigator.credentials` comes here, and goes on to main (browserPasskeys.ts), which
// names the site itself and asks the user. What the page gets back is built to look like the browser's own answer. Nothing
// here is trusted: a page can change all that runs beside it, and learns nothing by it.
import { contextBridge, ipcRenderer } from "electron";

type Answer = { response?: any; error?: { name: string; message: string }; native?: true };

type Policy = { allowsFeature(name: string): boolean };

/** Whether this frame may ask: a site's own page may, another site's frame in it only where the page allows it (its
 * `allow` attribute). Chromium has the frame's policy in place from the frame's first script, cross-site frames too. */
function allowed(create: boolean): boolean {
  const { permissionsPolicy, featurePolicy } = document as Document & { permissionsPolicy?: Policy; featurePolicy?: Policy };
  return (permissionsPolicy ?? featurePolicy)?.allowsFeature(`publickey-credentials-${create ? "create" : "get"}`) ?? window.top === window;
}

// A frame that may not ask keeps the browser's own, which refuses by itself.
if (allowed(false) || allowed(true)) contextBridge.executeInMainWorld({
  func: (ask: (id: number, create: boolean, options: string) => Promise<Answer>, cancel: (id: number) => void) => {
    const credentials = navigator.credentials;
    // None on a page that isn't secure.
    if (!credentials || !window.PublicKeyCredential) return;
    const bytes = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0)).buffer;
    const text = (source: BufferSource) => {
      const view = ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source);
      return btoa(Array.from(view, (byte) => String.fromCharCode(byte)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    };
    const known = (list: PublicKeyCredentialDescriptor[] = []) => Array.from(list, ({ id }) => ({ id: text(id) }));
    // The extensions a phone or a security key answers, their bytes in base64url as WebAuthn's JSON has them.
    type Salts = { first: BufferSource; second?: BufferSource };
    type Extensions = {
      credProps?: boolean;
      largeBlob?: { support?: string; read?: boolean; write?: BufferSource };
      prf?: { eval?: Salts; evalByCredential?: Record<string, Salts> };
    };
    const salts = ({ first, second }: Salts) => ({ first: text(first), ...(second && { second: text(second) }) });
    const extensionsJson = ({ credProps, largeBlob, prf }: Extensions) => ({
      ...(credProps && { credProps: true }),
      ...(largeBlob && {
        largeBlob: { support: largeBlob.support, read: largeBlob.read, ...(largeBlob.write && { write: text(largeBlob.write) }) },
      }),
      ...(prf && {
        prf: {
          ...(prf.eval && { eval: salts(prf.eval) }),
          ...(prf.evalByCredential && {
            evalByCredential: Object.fromEntries(Object.entries(prf.evalByCredential).map(([id, given]) => [id, salts(given)])),
          }),
        },
      }),
    });

    const creation = ({ challenge, rp, user, pubKeyCredParams, excludeCredentials, authenticatorSelection, extensions }: PublicKeyCredentialCreationOptions) => ({
      challenge: text(challenge),
      rp: { id: rp.id, name: String(rp.name ?? "") },
      user: { id: text(user.id), name: String(user.name ?? ""), displayName: String(user.displayName ?? "") },
      pubKeyCredParams: Array.from(pubKeyCredParams, ({ type, alg }) => ({ type, alg })),
      excludeCredentials: known(excludeCredentials),
      authenticatorSelection: {
        authenticatorAttachment: authenticatorSelection?.authenticatorAttachment,
        residentKey: authenticatorSelection?.residentKey,
        requireResidentKey: !!authenticatorSelection?.requireResidentKey,
        userVerification: authenticatorSelection?.userVerification,
      },
      extensions: extensionsJson((extensions ?? {}) as Extensions),
    });
    const request = ({ challenge, rpId, allowCredentials, userVerification, extensions }: PublicKeyCredentialRequestOptions) => ({
      challenge: text(challenge),
      rpId,
      allowCredentials: known(allowCredentials),
      userVerification,
      extensions: extensionsJson((extensions ?? {}) as Extensions),
    });

    // The browser's own classes can't be made by a script, so an answer is an object of that class with its members on it.
    const made = (type: { prototype: object }, members: object) =>
      Object.create(type.prototype, Object.fromEntries(Object.entries(members).map(([name, value]) => [name, { value, enumerable: true, configurable: true }])));
    // What `getClientExtensionResults()` gives: bytes as ArrayBuffers, where `toJSON()` keeps them base64url.
    const outputs = (given: any) => {
      const results = structuredClone(given ?? {});
      if (typeof results.largeBlob?.blob === "string") results.largeBlob.blob = bytes(results.largeBlob.blob);
      for (const salt of ["first", "second"]) if (typeof results.prf?.results?.[salt] === "string") results.prf.results[salt] = bytes(results.prf.results[salt]);
      return results;
    };
    const credential = (answer: any) => {
      const { response } = answer;
      const clientDataJSON = bytes(response.clientDataJSON);
      const authenticatorData = bytes(response.authenticatorData);
      return made(PublicKeyCredential, {
        id: answer.id,
        rawId: bytes(answer.rawId),
        type: answer.type,
        authenticatorAttachment: answer.authenticatorAttachment,
        getClientExtensionResults: () => outputs(answer.clientExtensionResults),
        toJSON: () => structuredClone(answer),
        response: response.attestationObject
          ? made(AuthenticatorAttestationResponse, {
              clientDataJSON,
              attestationObject: bytes(response.attestationObject),
              getTransports: () => [...response.transports],
              getAuthenticatorData: () => authenticatorData,
              getPublicKey: () => (response.publicKey ? bytes(response.publicKey) : null),
              getPublicKeyAlgorithm: () => response.publicKeyAlgorithm,
            })
          : made(AuthenticatorAssertionResponse, {
              clientDataJSON,
              authenticatorData,
              signature: bytes(response.signature),
              userHandle: response.userHandle ? bytes(response.userHandle) : null,
            }),
      });
    };

    let last = 0;
    for (const name of ["create", "get"] as const) {
      const real = credentials[name].bind(credentials) as (options?: CredentialCreationOptions & CredentialRequestOptions) => Promise<Credential | null>;
      credentials[name] = async (options?: CredentialCreationOptions & CredentialRequestOptions) => {
        if (!options?.publicKey) return real(options);
        const { signal, mediation } = options;
        signal?.throwIfAborted();
        // Passkeys in a page's autofill aren't offered, and such a request never shows a card: it waits for its page to end it.
        if (mediation === "conditional") {
          if (name === "create") throw new DOMException("The operation either timed out or was not allowed.", "NotAllowedError");
          return new Promise<never>((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
        }
        const asked = JSON.stringify(name === "create" ? creation(options.publicKey as PublicKeyCredentialCreationOptions) : request(options.publicKey));
        const id = ++last;
        const { promise: aborted, reject } = Promise.withResolvers<never>();
        const stop = () => {
          cancel(id);
          reject(signal!.reason);
        };
        signal?.addEventListener("abort", stop, { once: true });
        try {
          const { response, error, native } = await Promise.race([ask(id, name === "create", asked), aborted]);
          // Windows asks with its own window: Windows Hello, a phone or a security key.
          if (native) return await real(options);
          if (error) throw error.name === "TypeError" ? new TypeError(error.message) : new DOMException(error.message, error.name);
          return credential(response);
        } finally {
          signal?.removeEventListener("abort", stop);
        }
      };
    }

    Object.assign(PublicKeyCredential, {
      isUserVerifyingPlatformAuthenticatorAvailable: async () => true,
      isConditionalMediationAvailable: async () => false,
      getClientCapabilities: async () => ({
        conditionalCreate: false,
        conditionalGet: false,
        hybridTransport: true,
        passkeyPlatformAuthenticator: true,
        relatedOrigins: false,
        userVerifyingPlatformAuthenticator: true,
        "extension:credProps": true,
        "extension:largeBlob": true,
        "extension:prf": true,
      }),
    });
  },
  args: [
    (id: number, create: boolean, options: string): Promise<Answer> =>
      allowed(create)
        ? ipcRenderer.invoke("brigadier:guest-passkey", id, create, options)
        : Promise.resolve({ error: { name: "NotAllowedError", message: "Passkeys aren't allowed in this frame: its page doesn't let it use them." } }),
    (id: number) => ipcRenderer.send("brigadier:guest-passkey-cancel", id),
  ],
});
