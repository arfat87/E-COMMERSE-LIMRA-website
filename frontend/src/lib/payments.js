import { supabase as insforge } from './supabase.js';
import { resolveApiUrl } from './api-base.js';

export const PaymentService = {
  /**
   * Updates an order's payment status to 'paid' or 'unpaid' via secure database RPC.
   * @param {string} orderId - Order UUID
   * @param {'paid'|'unpaid'} status - New payment status
   * @param {string} [notes] - Optional change log notes
   */
  async updatePaymentStatus(orderId, status, notes = null) {
    const { data, error } = await insforge.database.rpc('update_order_payment_status', {
      p_order_id: orderId,
      p_payment_status: status,
      p_notes: notes
    });

    if (error) {
      throw new Error(error.message || JSON.stringify(error));
    }
    return data;
  },

  /**
   * Mark order as paid.
   * @param {string} orderId 
   * @param {string} [notes] 
   */
  async markAsPaid(orderId, notes = null) {
    return this.updatePaymentStatus(orderId, 'paid', notes);
  },

  /**
   * Mark order as unpaid.
   * @param {string} orderId 
   * @param {string} [notes] 
   */
  async markAsUnpaid(orderId, notes = null) {
    return this.updatePaymentStatus(orderId, 'unpaid', notes);
  },

  /**
   * Mark order as refunded.
   * @param {string} orderId 
   * @param {string} [notes] 
   */
  async markAsRefunded(orderId, notes = null) {
    return this.updatePaymentStatus(orderId, 'refunded', notes);
  },

  /**
   * Mark order as failed.
   * @param {string} orderId 
   * @param {string} [notes] 
   */
  async markAsFailed(orderId, notes = null) {
    return this.updatePaymentStatus(orderId, 'failed', notes);
  },

  /**
   * Retrieves payment audit logs for a specific order.
   * @param {string} orderId - Order UUID
   */
  async getPaymentHistory(orderId) {
    const { data, error } = await insforge.database
      .from('payment_history')
      .select('*')
      .eq('order_id', orderId)
      .order('created_at', { ascending: false });

    if (error) {
      throw new Error(error.message || JSON.stringify(error));
    }
    return data;
  },

  /**
   * Triggers a customer notification broadcast via WebSocket (real-time).
   * @param {string} customerPhone - Customer phone number
   * @param {object} order - Order details
   */
  async sendPaymentNotification(customerPhone, order) {
    const cleanPhone = String(customerPhone).replace(/\D/g, '').slice(-10);
    if (cleanPhone.length >= 10) {
      await insforge.realtime.publish(`customer-notifications:${cleanPhone}`, 'notification_created', {
        title: 'Payment Received',
        message: `Your payment for Order #${order.order_number} has been successfully verified.`,
        order_id: order.id,
        type: 'payment_received',
        created_at: new Date().toISOString()
      });
    }
  },

  /**
   * Creates an authoritative Razorpay gateway order bound to an existing internal order_id.
   * Never trusts client-side tampered totals when order_id is provided.
   */
  async createRazorpayOrder({ orderId, items, amount, customerPhone, receipt } = {}) {
    const res = await fetch(resolveApiUrl('/api/create-order'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(orderId ? { order_id: orderId } : {}),
        ...(Array.isArray(items) ? { items } : {}),
        ...(amount !== undefined ? { amount } : {}),
        ...(customerPhone ? { customerPhone } : {}),
        ...(receipt ? { receipt } : {}),
        currency: 'INR'
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      throw new Error(data?.error || 'Failed to initialize Razorpay payment order.');
    }
    return data;
  },

  /**
   * Verifies Razorpay signature + gateway captured amount strictly on the backend.
   * Fails closed — never marks paid if server verification fails.
   */
  async verifyRazorpayPayment({ razorpay_order_id, razorpay_payment_id, razorpay_signature, order_id, amount } = {}) {
    const res = await fetch(resolveApiUrl('/api/verify-payment'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
        ...(order_id ? { order_id } : {}),
        ...(amount !== undefined ? { amount } : {})
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      throw new Error(data?.error || 'Payment verification failed on server.');
    }
    return data;
  },

  /**
   * Extensible interface for syncing future online payment gateways (Stripe, Razorpay, etc.)
   * @param {string} orderId - Order UUID
   * @param {string} gatewayName - Name of the gateway (e.g. 'Stripe')
   * @param {string} gatewayPaymentId - Transaction Reference ID
   */
  async syncGatewayPayment(orderId, gatewayName, gatewayPaymentId) {
    console.log(`[PaymentService] Syncing order ${orderId} with gateway ${gatewayName} (Payment ID: ${gatewayPaymentId})`);
    return this.markAsPaid(orderId, `Paid via ${gatewayName}. Transaction Ref: ${gatewayPaymentId}`);
  }
};
