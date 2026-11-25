export default {
  async email(message, env) {
    const recipients = new Set((env.CONTACT_RECIPIENTS ?? '').split(',').map((address) => address.trim()));
    if (recipients.has('')) throw new Error('Empty contact recipient');

    // Wait for every copy, including when one destination fails.
    const deliveries = await Promise.allSettled([...recipients].map((address) => message.forward(address)));
    const failures = deliveries.filter((delivery) => delivery.status === 'rejected');
    if (failures.length) {
      // Provider messages can contain inbox addresses. Keep only diagnostic codes.
      const codes = failures.map(({ reason }) => /^E_[A-Z_]+$/.test(reason?.code) ? reason.code : 'UNKNOWN');
      console.error('Contact forwarding failures', codes);
      if (failures.length === recipients.size) throw new Error('All contact forwards failed');
    }
  },
};
