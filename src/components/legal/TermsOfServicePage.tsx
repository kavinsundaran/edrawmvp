
import React from 'react';

export const TermsOfServicePage: React.FC = () => {
  return (
    <main className="min-h-screen bg-[#F8F7FC] px-5 py-12 font-['Space_Grotesk',sans-serif] text-[#202044]">
      <article className="mx-auto max-w-3xl rounded-2xl border border-[#E9E5F3] bg-white p-7 shadow-sm sm:p-10">
        <a href="/" className="mb-8 inline-block text-sm font-semibold text-[#6254B8] hover:underline">
          ← Back to Capybara
        </a>

        <p className="mb-3 text-xs font-bold uppercase tracking-[0.2em] text-[#7566C8]">
          CAPYBARA ENGINEERING GRAPHICS
        </p>

        <h1 className="mb-3 text-3xl font-bold sm:text-4xl">Terms of Service</h1>
        <p className="mb-8 text-sm text-[#89869B]">Effective date: 26 December 2026</p>

        <div className="space-y-7 text-[15px] leading-7 text-[#55536A]">
          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">1. Introduction and Acceptance</h2>
            <p>
              Welcome to Capybara Engineering Graphics ("Capybara", "we", "our"
              or "us"). Capybara is an educational application designed to help
              users learn engineering drawing through interactive lessons,
              visualisations, OCR tools, AI-assisted explanations and learning
              progress features.
            </p>
            <p className="mt-2">
              By creating an account, accessing or using Capybara, you agree to
              these Terms of Service. If you do not agree, please do not use
              the application.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">2. Eligibility</h2>
            <p>
              Capybara is intended for college and university students aged
              18 years or older. By registering or using the application, you
              confirm that you meet this age requirement and have the legal
              capacity to agree to these terms.
            </p>
            <p className="mt-2">
              You must not use the application if you do not meet the
              applicable eligibility requirements.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">3. User Accounts</h2>
            <p>
              Certain Capybara features require an account. When registering,
              you agree to provide accurate and current information and keep
              your account details updated.
            </p>
            <ul className="mt-2 list-inside list-disc space-y-1">
              <li>Keep your login credentials confidential.</li>
              <li>Do not impersonate another person or create misleading accounts.</li>
              <li>Do not share or misuse another user's account.</li>
              <li>Notify us if you suspect unauthorised access to your account.</li>
            </ul>
            <p className="mt-2">
              You are responsible for activity carried out through your account,
              subject to applicable law.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">4. Permitted Use</h2>
            <p>
              You may use Capybara for personal, educational and lawful learning
              purposes. You agree not to:
            </p>
            <ul className="mt-2 list-inside list-disc space-y-1">
              <li>Use the application for unlawful or fraudulent activities.</li>
              <li>Attempt to access accounts, systems or information without authorisation.</li>
              <li>Interfere with the security or operation of the application.</li>
              <li>Upload malicious files, harmful code or content intended to disrupt the service.</li>
              <li>Copy, reverse engineer or redistribute application software except where permitted by law.</li>
              <li>Use the service to violate another person's rights.</li>
            </ul>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">5. Educational Content and AI Features</h2>
            <p>
              Capybara provides educational material, engineering drawing
              visualisations, OCR processing and AI-assisted explanations.
              These tools are intended to support learning and understanding.
            </p>
            <p className="mt-2">
              AI-generated responses and OCR results may contain errors,
              omissions or inaccurate interpretations. Results may depend on
              image quality, uploaded material and the AI systems used.
            </p>
            <p className="mt-2">
              You should independently verify important answers, calculations,
              diagrams and academic information. Capybara does not guarantee
              that generated content will always be accurate, complete or suitable
              for a particular academic requirement.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">6. Uploaded Files and User Content</h2>
            <p>
              You may submit images, PDFs, questions, feedback and other content
              through available application features. You remain responsible
              for the content you upload or publish.
            </p>
            <p className="mt-2">
              You must have the necessary rights or permissions to submit
              uploaded material. Do not upload confidential, unlawful,
              infringing or harmful content.
            </p>
            <p className="mt-2">
              By submitting content, you grant Capybara permission to process,
              store and use that content as reasonably necessary to provide
              the requested features, operate the service and maintain security,
              subject to our Privacy Policy.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">7. Community and Feedback Rules</h2>
            <p>
              Capybara may allow verified users to publish feedback and interact
              with community content. When using these features, you agree not to:
            </p>
            <ul className="mt-2 list-inside list-disc space-y-1">
              <li>Post abusive, threatening, harassing or discriminatory content.</li>
              <li>Share another person's private or confidential information without permission.</li>
              <li>Publish spam, scams or misleading material.</li>
              <li>Post content that infringes intellectual property rights.</li>
              <li>Misrepresent yourself or another user.</li>
            </ul>
            <p className="mt-2">
              We may review, restrict or remove content that violates these
              terms or applicable law. We may also restrict accounts involved
              in repeated or serious violations.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">8. Intellectual Property</h2>
            <p>
              The Capybara name, branding, application design, software,
              original learning materials and other application-owned content
              are protected by applicable intellectual property laws.
            </p>
            <p className="mt-2">
              You may not reproduce, distribute, commercially exploit or
              modify application-owned materials without permission, except
              where permitted by law.
            </p>
            <p className="mt-2">
              You retain ownership of content you create or upload, subject
              to the permissions granted in these terms.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">9. Third-Party Services</h2>
            <p>
              Capybara relies on third-party services and technologies,
              including Firebase, Google Gemini, OCR technologies, Netlify
              and Render, to provide certain features.
            </p>
            <p className="mt-2">
              Your use of features involving third-party services may also
              be subject to the applicable terms and policies of those
              providers. We are not responsible for independent third-party
              services beyond our reasonable control.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">10. Service Availability and Changes</h2>
            <p>
              We aim to keep Capybara available and functional, but we do not
              guarantee uninterrupted or error-free operation. Features may
              be modified, suspended or discontinued for maintenance,
              security, technical or business reasons.
            </p>
            <p className="mt-2">
              We may introduce new features, updates or changes to improve
              the application.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">11. Account Suspension and Termination</h2>
            <p>
              You may stop using Capybara and request deletion of your account
              through our account deletion page.
            </p>
            <a
              href="/delete-account"
              className="mt-3 inline-block font-bold text-[#6254B8] underline underline-offset-4"
            >
              Request Account Deletion
            </a>
            <p className="mt-3">
              We may suspend or terminate access where reasonably necessary
              to protect users, maintain security, comply with legal obligations
              or address violations of these terms.
            </p>
            <p className="mt-2">
              Account and personal information deletion is handled in accordance
              with our Privacy Policy and applicable legal requirements.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">12. Disclaimers</h2>
            <p>
              Capybara is provided on an "as available" basis to the extent
              permitted by applicable law. We do not guarantee uninterrupted
              availability, error-free operation or the accuracy of all
              educational, OCR or AI-generated results.
            </p>
            <p className="mt-2">
              The application is a learning aid and does not replace your
              own academic judgement, institutional instructions or
              professional advice where relevant.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">13. Limitation of Liability</h2>
            <p>
              To the extent permitted by applicable law, Capybara and its
              operators will not be liable for indirect, incidental or
              consequential losses arising from the use of, or inability
              to use, the application.
            </p>
            <p className="mt-2">
              Nothing in these terms excludes or limits liability where
              such exclusion or limitation is prohibited by applicable law.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">14. Changes to These Terms</h2>
            <p>
              We may update these Terms of Service when our application,
              services or legal requirements change. Updated terms will
              be published on this page with a revised effective date.
              Continued use of Capybara after changes take effect means
              that you acknowledge the updated terms, subject to
              applicable law.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">15. Contact Us</h2>
            <p>
              For questions about these Terms of Service, contact:
              {' '}
              <a
                href="mailto:capybaraofficial23@gmail.com"
                className="font-semibold text-[#6254B8] underline"
              >
                capybaraofficial23@gmail.com
              </a>
            </p>
          </section>
        </div>

        <footer className="mt-10 border-t border-[#EEEAF5] pt-5 text-center text-xs text-[#89869B]">
          © {new Date().getFullYear()} Capybara Engineering Graphics
        </footer>
      </article>
    </main>
  );
};
