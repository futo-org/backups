import { moduleFunction } from '../../../testbridge/js/glue.mjs';

export const safeParse = (module, name) => {
  const parse = moduleFunction(module, name);
  return (...input) => {
    try {
      return { success: true, data: parse(...input) };
    } catch (error) {
      if (error.name !== 'ZodError') {
        throw error;
      }
      return { success: false, error: { issues: JSON.parse(error.message) } };
    }
  };
};
