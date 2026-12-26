import React from 'react';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { useSiteConfig } from '../../core/site-config.js';

interface PrivacyPolicyViewProps {
  onBack: () => void;
}

export const PrivacyPolicyView: React.FC<PrivacyPolicyViewProps> = ({ onBack }) => {
  const { config: cms } = useSiteConfig();
  return (
    <div className="min-h-screen bg-[#f8fafc] text-[#0f172a]">
      <div className="max-w-3xl mx-auto px-5 py-8 pb-16">
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#e2e8f0] mb-6">
          <div className="flex items-center gap-3">
            <img
              src={cms.logo_url || '/images/logo.png'}
              alt={`${cms.brand_name} Logo`}
              className="w-10 h-10 rounded-full object-cover border-2 border-[#0c831f]"
            />
            <div>
              <p className="font-bold text-base tracking-tight text-[#0f172a]">{cms.brand_name}</p>
              <p className="text-xs text-[#64748b]">{cms.address}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#e2e8f0] bg-white hover:bg-[#f0fdf4] hover:border-[#bbf7d0] text-xs font-bold text-[#0f172a] cursor-pointer transition-colors"
          >
            <ArrowLeft className="w-4 h-4 text-[#0c831f]" />
            <span>Back to Menu</span>
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs font-bold text-[#0c831f] uppercase tracking-wider mb-1">
          <ShieldCheck className="w-4 h-4" />
          <span>Customer Privacy &amp; Data Protection</span>
        </div>
        <h1 className="font-display text-3xl font-extrabold text-[#0f172a] mb-1">Privacy Policy</h1>
        {cms.privacy_policy_md && (
          <div className="rounded-2xl bg-white border border-[#e2e8f0] p-5 text-sm text-slate-700 leading-relaxed whitespace-pre-line mb-6">
            {cms.privacy_policy_md}
          </div>
        )}
        {cms.terms_md && (
          <div className="rounded-2xl bg-white border border-[#e2e8f0] p-5 text-sm text-slate-700 leading-relaxed whitespace-pre-line mb-6">
            <h2 className="text-base font-extrabold text-[#0c831f] mb-2">Terms &amp; Refund Policy</h2>
            {cms.terms_md}
          </div>
        )}
        <p className="text-xs text-[#64748b] mb-4">
          Effective date: <strong>10 June 2026</strong> &middot; Last updated: 10 June 2026
        </p>
        <p className="text-sm text-slate-700 leading-relaxed mb-4">
          This Privacy Policy explains how <strong>LIMRA RESTAURANT</strong> (&quot;we&quot;, &quot;us&quot;,
          &quot;our&quot;) collects, uses, discloses and safeguards your information when you use our mobile
          application and website (together, the &quot;Service&quot;). By using the Service you agree to the
          practices described here.
        </p>

        <div className="rounded-2xl bg-[#f0fdf4] border border-[#bbf7d0] p-4 text-sm text-[#0f172a] mb-6 leading-relaxed">
          <strong>Quick summary</strong> — We collect only the information needed to deliver your food orders,
          process payments, provide customer support and improve the Service. We do <em>not</em> sell your personal
          data. Payments are processed by <strong>Razorpay</strong>, a PCI-DSS compliant provider; we never see or
          store your full card or UPI credentials.
        </div>

        <div className="space-y-6 text-sm text-slate-700 leading-relaxed">
          <section>
            <h2 className="text-base font-extrabold text-[#0c831f] mb-2">1. Information we collect</h2>
            <h3 className="font-bold text-[#0f172a] mb-1">a) Information you provide</h3>
            <ul className="list-disc pl-5 space-y-1">
              <li>
                <strong>Account</strong>: name, email address, mobile phone number, hashed password (or Google account
                identifier if you sign in with Google).
              </li>
              <li>
                <strong>Delivery addresses</strong>: house/flat number, street, landmark, delivery instructions, and
                optional pinned GPS coordinates.
              </li>
              <li>
                <strong>Order details</strong>: menu items, quantities, special instructions, order history, order status.
              </li>
              <li>
                <strong>Bookings</strong>: table / event booking details you provide (date, time, guests, occasion,
                special requests).
              </li>
              <li>
                <strong>Payment</strong>: transaction identifiers returned by Razorpay (payment ID, order ID, signature).
                We do <strong>not</strong> collect or store your card number, CVV, UPI PIN or bank credentials.
              </li>
            </ul>
            <h3 className="font-bold text-[#0f172a] mt-3 mb-1">b) Information collected automatically</h3>
            <ul className="list-disc pl-5 space-y-1">
              <li>
                <strong>Device &amp; usage</strong>: device model, OS version, app version, language, and diagnostic
                stability patterns.
              </li>
              <li>
                <strong>Approximate location</strong>: derived from the delivery address or GPS pin you choose to share for
                delivery distance pricing. We do not continuously track your background GPS.
              </li>
              <li>
                <strong>Session data</strong>: authentication tokens stored securely on your device to keep you signed in.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-base font-extrabold text-[#0c831f] mb-2">2. How we use your information</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li>Create and manage your account, secure your login and prevent fraud.</li>
              <li>Take, confirm, prepare and deliver your food orders to the address you provide.</li>
              <li>Process payments via Razorpay and issue GST-compliant receipts, refunds and cancellations.</li>
              <li>Send order status updates and important service messages.</li>
              <li>Improve the Service, diagnose bugs, prevent abuse and comply with applicable law.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-base font-extrabold text-[#0c831f] mb-2">3. Sharing of information</h2>
            <p className="mb-2">
              We share personal data only in limited situations and only to the extent necessary:
            </p>
            <ul className="list-disc pl-5 space-y-1">
              <li>
                <strong>Delivery staff</strong> — your name, phone number, delivery address and order contents are shared
                with our delivery rider(s) so they can complete delivery.
              </li>
              <li>
                <strong>Payment processor (Razorpay Software Pvt. Ltd.)</strong> — for processing payments, refunds and
                fraud prevention (
                <a
                  href="https://razorpay.com/privacy/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#0c831f] underline font-medium"
                >
                  razorpay.com/privacy
                </a>
                ).
              </li>
              <li>
                <strong>Cloud infrastructure &amp; service providers</strong> — hosting, database and transactional
                messaging vendors operating under confidentiality obligations.
              </li>
              <li>
                <strong>Legal &amp; safety</strong> — if required by law, court order, or to protect safety.
              </li>
            </ul>
            <p className="mt-2 font-semibold text-[#0f172a]">
              We do not sell your personal information to third parties.
            </p>
          </section>

          <section>
            <h2 className="text-base font-extrabold text-[#0c831f] mb-2">4. Device permissions</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li><strong>Internet</strong> — required to load the menu, place orders and process payments.</li>
              <li><strong>Location (optional)</strong> — to calculate distance delivery fee and pre-fill your address.</li>
              <li><strong>Notifications (optional)</strong> — to send live order status updates.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-base font-extrabold text-[#0c831f] mb-2">5. Data retention &amp; security</h2>
            <p>
              We retain account and order information as needed to provide the Service and satisfy Indian tax and
              accounting rules (typically up to 8 years for tax invoices). All traffic is encrypted over HTTPS/TLS with
              least-privilege database access controls.
            </p>
          </section>

          <section>
            <h2 className="text-base font-extrabold text-[#0c831f] mb-2">6. Your rights &amp; Grievance Officer</h2>
            <p className="mb-3">
              You may access or update your profile, saved addresses, and notification preferences in the Customer Account
              modal, or request account deletion by emailing{' '}
              <a href="mailto:limrarestaurant99@gmail.com" className="text-[#0c831f] underline font-medium">
                limrarestaurant99@gmail.com
              </a>
              .
            </p>
            <div className="rounded-2xl bg-white border border-[#e2e8f0] p-4 space-y-1.5 text-xs sm:text-sm">
              <div>
                <strong className="inline-block w-20 text-[#0c831f]">Name</strong> Grievance Officer, LIMRA RESTAURANT
              </div>
              <div>
                <strong className="inline-block w-20 text-[#0c831f]">Email</strong>{' '}
                <a href="mailto:limrarestaurant99@gmail.com" className="text-[#0c831f] underline">
                  limrarestaurant99@gmail.com
                </a>
              </div>
              <div>
                <strong className="inline-block w-20 text-[#0c831f]">Phone</strong>{' '}
                <a href="tel:+919739083418" className="text-[#0c831f] underline">
                  +91 97390 83418
                </a>
              </div>
              <div>
                <strong className="inline-block w-20 text-[#0c831f]">Address</strong> Nimtala, Alangiri, Egra Solpatta
                Road, Egra, Purba Medinipur - 721420, West Bengal, India
              </div>
              <div>
                <strong className="inline-block w-20 text-[#0c831f]">Hours</strong> Mon – Sun, 11:00 AM – 10:30 PM IST
              </div>
            </div>
          </section>
        </div>

        <footer className="mt-10 pt-6 border-t border-[#e2e8f0] text-center text-xs text-[#64748b]">
          © 2026 LIMRA RESTAURANT. All rights reserved.
        </footer>
      </div>
    </div>
  );
};
