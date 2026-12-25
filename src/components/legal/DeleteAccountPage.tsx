import React from 'react';

export const DeleteAccountPage: React.FC = () => {
  const email = 'capybaraofficial23@gmail.com';

  const subject = 'Capybara Account Deletion Request';
  const body = `Hello Capybara Support,

I would like to request permanent deletion of my Capybara account.

Registered email address:
CAPYID (if known):

I understand that Capybara may need to verify my account ownership before processing this request.

Please confirm when the deletion request has been processed.

Thank you.`;

  const mailto = `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

  return (
    <main className="min-h-screen bg-[#F8F7FC] px-5 py-12 font-['Space_Grotesk',sans-serif] text-[#202044]">
      <div className="mx-auto max-w-2xl">
        <a href="/" className="mb-10 inline-block text-sm font-semibold text-[#6254B8] hover:underline">
          ← Back to Capybara
        </a>

        <div className="rounded-2xl border border-[#E9E5F3] bg-white p-7 shadow-sm sm:p-10">
          <p className="mb-3 text-xs font-bold uppercase tracking-[0.2em] text-[#7566C8]">
            CAPYBARA SUPPORT
          </p>

          <h1 className="mb-4 text-3xl font-bold tracking-tight sm:text-4xl">
            Request Account Deletion
          </h1>

          <p className="mb-8 leading-7 text-[#66647A]">
            You can request permanent deletion of your Capybara account and
            associated personal data using the instructions below.
          </p>

          <section className="mb-8">
            <h2 className="mb-3 text-lg font-bold">How to request deletion</h2>
            <ol className="list-inside list-decimal space-y-3 leading-7 text-[#55536A]">
              <li>Open the email request using the button below.</li>
              <li>Enter the email address registered with your Capybara account.</li>
              <li>Include your CAPYID if you know it.</li>
              <li>Send the request to our support team.</li>
            </ol>
          </section>

          <a
            href={mailto}
            className="mb-8 inline-flex w-full items-center justify-center rounded-xl bg-[#6254B8] px-6 py-4 text-center font-bold text-white transition hover:bg-[#50439F]"
          >
            Email Account Deletion Request
          </a>

          <section className="mb-8 border-t border-[#EEEAF5] pt-7">
            <h2 className="mb-3 text-lg font-bold">What will be deleted?</h2>
            <ul className="list-inside list-disc space-y-2 leading-7 text-[#55536A]">
              <li>Your Capybara authentication account.</li>
              <li>Your student profile and CAPYID association.</li>
              <li>Your synced learning progress and activity data.</li>
              <li>Feedback posts authored by your account.</li>
              <li>Locally stored batch OCR data associated with your account, when deletion is completed through the app's account deletion process.</li>
            </ul>
          </section>

          <section className="mb-8 border-t border-[#EEEAF5] pt-7">
            <h2 className="mb-3 text-lg font-bold">Verification and processing</h2>
            <p className="leading-7 text-[#55536A]">
              Our support team may contact you to verify ownership of the
              account before processing your request. We will confirm the
              outcome after reviewing and processing the request. Certain
              information may be retained where required by law or for
              legitimate security purposes.
            </p>
          </section>

          <section className="border-t border-[#EEEAF5] pt-7">
            <h2 className="mb-3 text-lg font-bold">Need help?</h2>
            <p className="leading-7 text-[#55536A]">
              Contact us at{' '}
              <a className="font-semibold text-[#6254B8] hover:underline" href={`mailto:${email}`}>
                {email}
              </a>
              .
            </p>
          </section>
        </div>

        <p className="mt-6 text-center text-xs text-[#89869B]">
          © {new Date().getFullYear()} Capybara Engineering Graphics
        </p>
      </div>
    </main>
  );
};
