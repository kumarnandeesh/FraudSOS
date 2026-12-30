export function createAIController(groqService) {
  return {
    getStatus(_req, res) {
      if (!groqService) {
        return res.json({
          configured: false,
          degraded: true,
          lastErrorCode: 'MISSING_API_KEY',
          models: null,
          modelVerification: null,
        });
      }
      return res.json(groqService.getStatus());
    },
  };
}
