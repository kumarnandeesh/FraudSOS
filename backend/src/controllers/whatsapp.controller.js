export function createWhatsAppController(whatsappService) {
  return {
    getStatus(req, res) {
      if (!whatsappService) {
        return res.json({
          initialized: false,
          authenticated: false,
          ready: false,
          message: 'WhatsApp service is not attached.',
        });
      }
      return res.json(whatsappService.getStatus());
    },
  };
}
