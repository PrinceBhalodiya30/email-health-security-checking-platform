import {
  clearCachedChallenge,
  getChallengeCacheKey,
  readCachedChallenge,
  writeCachedChallenge,
} from "@/features/domains/detail/challenge-cache";

describe("domain verification challenge sessionStorage cache", () => {
  const userId = "user-1";
  const domainId = "dom-1";
  const futureExpiry = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const sample = {
    txtName: "_emailhealth-verify.shop.example",
    txtValue: "emailhealth-verify=token123",
    expiresAt: futureExpiry,
  };

  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it("writes and reads a valid unexpired challenge scoped to user and domain", () => {
    writeCachedChallenge(userId, domainId, sample);
    expect(readCachedChallenge(userId, domainId)).toEqual(sample);
    expect(readCachedChallenge("other-user", domainId)).toBeNull();
    expect(readCachedChallenge(userId, "other-domain")).toBeNull();
  });

  it("clears and returns null for an expired challenge", () => {
    writeCachedChallenge(userId, domainId, {
      ...sample,
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    expect(readCachedChallenge(userId, domainId)).toBeNull();
    expect(
      window.sessionStorage.getItem(getChallengeCacheKey(userId, domainId)),
    ).toBeNull();
  });

  it("clears and returns null for corrupt JSON", () => {
    window.sessionStorage.setItem(
      getChallengeCacheKey(userId, domainId),
      "{bad-json",
    );
    expect(readCachedChallenge(userId, domainId)).toBeNull();
    expect(
      window.sessionStorage.getItem(getChallengeCacheKey(userId, domainId)),
    ).toBeNull();
  });

  it("removes the entry on clearCachedChallenge", () => {
    writeCachedChallenge(userId, domainId, sample);
    clearCachedChallenge(userId, domainId);
    expect(readCachedChallenge(userId, domainId)).toBeNull();
  });
});
