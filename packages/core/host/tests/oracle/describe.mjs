export const describe = (error) => {
  if (!(error instanceof Error)) {
    return { thrown: String(error) };
  }
  const fields = Object.entries(error).filter(([name]) => name !== 'cause' && name !== 'errors');
  return {
    class: error.constructor.name,
    name: error.name,
    message: error.message,
    fields,
    ...(error.errors && { errors: error.errors.map((inner) => describe(inner)) }),
    ...(error.cause !== undefined && { cause: describe(error.cause) }),
  };
};
