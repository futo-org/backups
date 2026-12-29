/** `admin.SessionService` is the `SessionService` that shares its name with the one of the API role. */
export const exportedName = (registered) => registered.slice(registered.lastIndexOf('.') + 1);
