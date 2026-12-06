const LEGACY_INTERACTIONS_KEY = "agent_completed_interactions";
const USER_INTERACTIONS_PREFIX = "agent_completed_interactions_";

let hasMigratedLegacy = false;

/**
 * Returns the user-specific localStorage key for completed interactions.
 */
export function getInteractionsStorageKey(userId = "demo_user") {
  const normalizedUser =
    typeof userId === "string" && userId.trim() ? userId.trim() : "demo_user";
  return `${USER_INTERACTIONS_PREFIX}${normalizedUser}`;
}

/**
 * Migrates any legacy global interaction count to demo_user once,
 * without overwriting an existing demo_user count or assigning it to other users.
 */
export function migrateLegacyInteractionCount() {
  if (hasMigratedLegacy) return;
  hasMigratedLegacy = true;

  if (typeof window === "undefined" || !window.localStorage) return;

  try {
    const legacyRaw = window.localStorage.getItem(LEGACY_INTERACTIONS_KEY);
    if (legacyRaw === null) return;

    const legacyCount = parseInt(legacyRaw, 10);
    const demoKey = getInteractionsStorageKey("demo_user");

    if (
      !isNaN(legacyCount) &&
      legacyCount >= 0 &&
      window.localStorage.getItem(demoKey) === null
    ) {
      window.localStorage.setItem(demoKey, String(legacyCount));
    }

    window.localStorage.removeItem(LEGACY_INTERACTIONS_KEY);
  } catch {
    // Ignore localStorage access errors in restricted environments
  }
}

/**
 * Reads the persisted completed interaction count for a specific user.
 */
export function getCompletedInteractions(userId = "demo_user") {
  migrateLegacyInteractionCount();

  if (typeof window === "undefined" || !window.localStorage) return 0;

  try {
    const raw = window.localStorage.getItem(getInteractionsStorageKey(userId));
    const count = parseInt(raw, 10);
    return !isNaN(count) && count >= 0 ? count : 0;
  } catch {
    return 0;
  }
}

/**
 * Increments and persists the completed interaction count for a specific user.
 */
export function incrementCompletedInteractions(userId = "demo_user") {
  migrateLegacyInteractionCount();

  const nextCount = getCompletedInteractions(userId) + 1;

  if (typeof window !== "undefined" && window.localStorage) {
    try {
      window.localStorage.setItem(
        getInteractionsStorageKey(userId),
        String(nextCount)
      );
    } catch (storageErr) {
      console.warn(
        "Could not persist interaction count to localStorage:",
        storageErr
      );
    }
  }

  return nextCount;
}
