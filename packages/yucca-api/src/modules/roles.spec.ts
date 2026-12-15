describe('role modules', () => {
  beforeAll(() => {
    for (const key of Object.keys(process.env)) {
      if (key === 'YUCCA_API_PORT' || (key.startsWith('OIDC_') && !key.startsWith('OIDC_ADMIN_'))) {
        delete process.env[key];
      }
    }
  });

  it('loads the admin module without the customer API settings', async () => {
    await expect(import('src/modules/admin.module.js')).resolves.toHaveProperty('AdminModule');
  });

  it('loads the worker module without the customer API settings', async () => {
    await expect(import('src/modules/worker.module.js')).resolves.toHaveProperty('WorkerModule');
  });
});
