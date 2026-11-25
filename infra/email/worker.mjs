export default {
  async email(message, env) {
    const recipients = new Set(env.CONTACT_RECIPIENTS.split(',').map((address) => address.trim()));
    if (recipients.has('')) throw new Error('Empty contact recipient');

    // Wait for every copy, including when one destination fails.
    const deliveries = await Promise.allSettled([...recipients].map((address) => message.forward(address)));
    if (deliveries.some((delivery) => delivery.status === 'rejected')) {
      throw new Error('Contact email forwarding failed');
    }
  },
};
