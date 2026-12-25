import React from 'react';

export const PrivacyPolicyPage: React.FC = () => {
  return (
    <main className="min-h-screen bg-[#F8F7FC] px-5 py-12 font-['Space_Grotesk',sans-serif] text-[#202044]">
      <article className="mx-auto max-w-3xl rounded-2xl border border-[#E9E5F3] bg-white p-7 shadow-sm sm:p-10">
        <a href="/" className="mb-8 inline-block text-sm font-semibold text-[#6254B8] hover:underline">
          ← Back to Capybara
        </a>

        <p className="mb-3 text-xs font-bold uppercase tracking-[0.2em] text-[#7566C8]">
          CAPYBARA ENGINEERING GRAPHICS
        </p>

        <h1 className="mb-3 text-3xl font-bold sm:text-4xl">Privacy Policy</h1>
        <p className="mb-8 text-sm text-[#89869B]">Effective date: 25 December 2026</p>

        <div className="space-y-7 text-[15px] leading-7 text-[#55536A]">
          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">1. Introduction</h2>
            <p>
              Capybara Engineering Graphics ("Capybara", "we", "our" or "us") is an
              educational application designed to help users learn engineering drawing
              through interactive lessons, visualisations, problem-solving tools and
              learning progress tracking. This policy explains how we collect, use,
              store and protect information.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">2. Information We Collect</h2>
            <h3 className="mb-1 font-bold text-[#302E49]">Account information</h3>
            <p>
              We may collect your full name, email address, college or institution,
              student details supplied during registration, authentication provider
              information and unique Capybara ID (CAPYID).
            </p>
            <h3 className="mb-1 mt-3 font-bold text-[#302E49]">Learning and activity information</h3>
            <p>
              This may include modules visited and completed, problems solved,
              questions scanned, learning time, activity and learning progress.
            </p>
            <h3 className="mb-1 mt-3 font-bold text-[#302E49]">Feedback information</h3>
            <p>
              Feedback category, post content, author name, CAPYID, mentions and
              post creation or update information may be collected when you use
              the feedback community.
            </p>
            <h3 className="mb-1 mt-3 font-bold text-[#302E49]">Images and OCR information</h3>
            <p>
              Images and associated information submitted through scanning and OCR
              features may be processed to recognise engineering drawing questions
              and generate relevant results.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">3. How We Use Information</h2>
            <ul className="list-inside list-disc space-y-1">
              <li>Create and maintain user accounts.</li>
              <li>Authenticate users and secure accounts.</li>
              <li>Provide engineering drawing learning features.</li>
              <li>Save and synchronise learning progress.</li>
              <li>Process scanned questions and generate explanations.</li>
              <li>Operate the feedback community.</li>
              <li>Respond to support and account deletion requests.</li>
            </ul>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">4. Third-Party Services</h2>
            <p>
              Capybara uses Firebase Authentication and Cloud Firestore for
              authentication, profiles, learning progress and community information.
              Google Gemini services may process information submitted for AI-powered
              question processing. OCR may use Tesseract locally or through our backend.
              Our website and backend infrastructure are hosted through Netlify and Render.
            </p>
            <p className="mt-2">
              These providers may process technical information necessary to provide
              their services under their respective terms and privacy policies.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">5. Local Storage and Retention</h2>
            <p>
              Capybara uses local browser and device storage for certain preferences,
              learning information and temporary application data. Batch OCR information,
              including associated records and images, is stored in local IndexedDB
              storage. Its default retention setting is 30 days, subject to application
              settings. Users can delete individual batches or clear locally stored
              batch OCR data through the application.
            </p>
            <p className="mt-2">
              Account deletion through the app also triggers deletion of associated
              local batch OCR data on that device. An external deletion request does
              not remotely erase local data on other devices.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">6. Sharing of Information</h2>
            <p>
              We do not sell personal information. Information may be processed by
              service providers where necessary to operate Capybara. Feedback community
              content may be visible to other verified users and authorised administrators.
              Information may also be disclosed where required by applicable law.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">7. Security</h2>
            <p>
              We use measures including Firebase authentication, access-controlled
              database rules and backend authentication checks. However, no electronic
              storage or transmission method can be guaranteed completely secure.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">8. Account and Data Deletion</h2>
            <p>
              Users can request permanent deletion of their Capybara accounts and
              associated personal information through our public account deletion page.
            </p>
            <a
              href="/delete-account"
              className="mt-3 inline-block font-bold text-[#6254B8] underline underline-offset-4"
            >
              Request Account Deletion
            </a>
            <p className="mt-3">
              Users may also email capybaraofficial23@gmail.com. Our support team may
              request information to verify account ownership before processing a request.
              Deletion covers the authentication account, student profile, CAPYID
              association, synced learning information and feedback posts authored
              by the account. Local batch OCR data is handled separately as described
              in Section 5.
            </p>
            <p className="mt-2">
              Certain information may be retained where required by law or for
              legitimate security purposes. Users will receive confirmation after
              their request has been reviewed and processed.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">9. Children's Privacy and Age Eligibility</h2>
            <p>
              Capybara does not knowingly collect personal information from children
              in violation of applicable privacy laws. Users should only use the
              application where they meet the applicable age requirements and
              eligibility conditions for the services and third-party technologies
              used by Capybara.
            </p>
            <p className="mt-2">
              Parents or guardians who have privacy concerns may contact
              capybaraofficial23@gmail.com.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">10. Changes to This Policy</h2>
            <p>
              We may update this policy when application functionality, data practices
              or legal requirements change. Updated versions will be published on
              our official website with a revised effective date.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-bold text-[#202044]">11. Contact Us</h2>
            <p>
              For privacy questions or account deletion requests, contact:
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
