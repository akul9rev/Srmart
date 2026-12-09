import React, { useState } from 'react';
import { useSEO } from '../hooks/useSEO';

export default function ProcessPage({ onNavigate }) {
  useSEO({
    title: 'Campus Guide & Safety — Srmart',
    description: 'Learn how to safely buy, sell, negotiate, and exchange student essentials across SRM campus locations (Java Green, Tech Park, UB Building, Arch Gate, and Hostels).',
    canonicalPath: '/process',
    noindex: false,
    keywords: 'srm mart guide, srm campus trade safety, srm marketplace meetup points, srm ktr java green, srm tech park, srm arch gate, srm mart how it works, srm campus marketplace, srm chennai',
  });

  const [activeTab, setActiveTab] = useState(0);
  const [formSubmitted, setFormSubmitted] = useState(false);
  const [formError, setFormError] = useState('');
  const [supportName, setSupportName] = useState('');
  const [supportEmail, setSupportEmail] = useState('');
  const [supportDept, setSupportDept] = useState('');
  const [supportMessage, setSupportMessage] = useState('');

  const handleNav = (path, e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (typeof onNavigate === 'function') {
      onNavigate(path);
    } else if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new Event('popstate'));
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    setFormError('');
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setFormError("You're offline. Connect to Wi-Fi or mobile data to open email support.");
      return;
    }
    const cleanName = supportName.trim();
    const cleanEmail = supportEmail.trim();
    const cleanDept = supportDept.trim();
    const cleanMsg = supportMessage.trim();
    if (!cleanName || !cleanEmail || !cleanDept || !cleanMsg) {
      setFormError('Please fill out all fields before submitting.');
      return;
    }
    const subject = encodeURIComponent(`SRMART Campus Support: ${cleanName}`);
    const body = encodeURIComponent(`Name: ${cleanName}\nEmail: ${cleanEmail}\nDepartment/Hostel: ${cleanDept}\n\nQuery:\n${cleanMsg}`);
    try {
      window.location.href = `mailto:support@srmart.in?subject=${subject}&body=${body}`;
      setFormSubmitted(true);
      setSupportName('');
      setSupportEmail('');
      setSupportDept('');
      setSupportMessage('');
      setTimeout(() => setFormSubmitted(false), 5000);
    } catch {
      setFormError('Unable to open your email app. Please write directly to support@srmart.in.');
    }
  };

  const tabs = [
    { labelShort: 'Posting', labelFull: 'Posting & Listing' },
    { labelShort: 'Safety', labelFull: 'Student Safety' },
    { labelShort: 'Rentals', labelFull: 'Rentals & Deposits' },
    { labelShort: 'Community', labelFull: 'Campus Guidelines' },
  ];

  return (
    <div className="min-h-screen bg-off-white">
      {/* Hero Section */}
      <section className="relative bg-off-white pt-24 pb-16 sm:pt-28 lg:pt-32 lg:pb-24 overflow-hidden">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[200%] max-w-[2368px] h-[578px] pointer-events-none opacity-60 z-0">
          <img 
            alt="LED Matrix" 
            src="/images/led-matrix.png" 
            onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.style.display = 'none'; }}
            className="w-full h-full object-cover scale-y-[-1]" 
          />
        </div>

        <div className="max-w-[1802px] mx-auto px-4 sm:px-6 lg:px-[60px] w-full relative z-10">
          <div className="text-center mb-8 lg:mb-12">
            <h1 className="text-4xl md:text-5xl lg:text-[56px] xl:text-[64px] font-medium leading-[1.1] lg:leading-[70px] tracking-[-2.56px] text-black mb-4">
              The SR<span className="text-[#70D100]">MART</span> Guide
            </h1>
            <p className="text-dark-grey text-base sm:text-lg max-w-2xl mx-auto">
              How SRM students safely list, rent, buy, and trade gear across campus.
            </p>
          </div>

          {/* Methodology Interactive Card */}
          <div className="bg-black rounded-[16px] min-h-[600px] sm:min-h-[550px] lg:min-h-[600px] xl:min-h-[650px] relative overflow-hidden border border-white/10 shadow-2xl">
            {/* Pill Buttons Header */}
            <div className="absolute top-4 left-4 right-4 sm:top-6 sm:left-6 sm:right-auto lg:top-8 lg:left-8 xl:top-10 xl:left-10 z-30 flex flex-wrap gap-2 sm:gap-2 lg:gap-3 cursor-pointer">
              {tabs.map((tab, idx) => (
                <button
                  key={idx}
                  onClick={() => setActiveTab(idx)}
                  className={`relative h-8 sm:h-8 lg:h-8 xl:h-9 px-3 sm:px-3 lg:px-4 rounded-full overflow-hidden transition-all duration-300 cursor-pointer ${
                    activeTab === idx
                      ? 'bg-[#70D100] text-black shadow-md'
                      : 'bg-[#2a2a2a] text-white/60 hover:text-white/80'
                  }`}
                >
                  <span className="relative z-10 text-xs sm:text-xs lg:text-sm font-medium whitespace-nowrap">
                    <span className="sm:hidden">{tab.labelShort}</span>
                    <span className="hidden sm:inline">{tab.labelFull}</span>
                  </span>
                </button>
              ))}
            </div>

            {/* Tab 0: Posting & Listing */}
            <div 
              className={`p-6 sm:p-10 lg:p-12 xl:p-16 pt-20 sm:pt-24 lg:pt-28 xl:pt-32 absolute inset-0 transition-all duration-500 ${
                activeTab === 0 
                  ? 'opacity-100 z-10 translate-x-0 pointer-events-auto' 
                  : 'opacity-0 z-0 translate-x-8 pointer-events-none'
              }`}
            >
              <div className="flex flex-col xl:flex-row xl:items-start xl:justify-between gap-6 lg:gap-8 xl:gap-24 h-full pb-16">
                <h2 className="text-3xl sm:text-4xl lg:text-[42px] xl:text-[56px] font-medium leading-[1.15] tracking-[-1.5px] text-white xl:max-w-[450px]">
                  Posting & Listing Your Gear
                </h2>
                <p className="text-base sm:text-lg lg:text-xl xl:text-[22px] text-white/90 leading-[1.5] xl:max-w-[650px] xl:text-right">
                  Listing your items on SRMART takes under a minute. Simply upload clear photos of your textbook edition, lab coat size, or tech specs, specify whether it's available for outright sale or daily/semester rental, set your price, and publish. Manage all inquiries directly through in-app campus chats.
                </p>
              </div>
            </div>

            {/* Tab 1: Student Safety */}
            <div 
              className={`p-6 sm:p-10 lg:p-12 xl:p-16 pt-20 sm:pt-24 lg:pt-28 xl:pt-32 absolute inset-0 transition-all duration-500 ${
                activeTab === 1 
                  ? 'opacity-100 z-10 translate-x-0 pointer-events-auto' 
                  : 'opacity-0 z-0 translate-x-8 pointer-events-none'
              }`}
            >
              <div className="flex flex-col xl:flex-row xl:items-start xl:justify-between gap-6 lg:gap-8 xl:gap-24 h-full pb-16">
                <h2 className="text-3xl sm:text-4xl lg:text-[42px] xl:text-[56px] font-medium leading-[1.15] tracking-[-1.5px] text-white xl:max-w-[450px]">
                  Student Identity & Safety
                </h2>
                <p className="text-base sm:text-lg lg:text-xl xl:text-[22px] text-white/90 leading-[1.5] xl:max-w-[650px] xl:text-right">
                  Safety is our highest priority. Every SRMART user must verify their account using their official @srmist.edu.in college email. All transactions take place in-person at designated well-lit campus landmarks like Tech Park, Java Canteen, UB, or Clock Tower for complete peace of mind.
                </p>
              </div>
            </div>

            {/* Tab 2: Rentals & Deposits */}
            <div 
              className={`p-6 sm:p-10 lg:p-12 xl:p-16 pt-20 sm:pt-24 lg:pt-28 xl:pt-32 absolute inset-0 transition-all duration-500 ${
                activeTab === 2 
                  ? 'opacity-100 z-10 translate-x-0 pointer-events-auto' 
                  : 'opacity-0 z-0 translate-x-8 pointer-events-none'
              }`}
            >
              <div className="flex flex-col xl:flex-row gap-6 lg:gap-8 xl:gap-16 h-full">
                <h2 className="text-2xl sm:text-3xl lg:text-[36px] xl:text-[56px] font-medium leading-[1.15] tracking-[-1.5px] text-white xl:max-w-[450px] flex-shrink-0">
                  Campus Rental & Booking Rules
                </h2>
                <div className="flex-1 max-w-[806px] ml-auto relative">
                  <div className="absolute left-3 top-[12px] bottom-[12px] w-[6px] rounded-full overflow-hidden">
                    <div 
                      className="w-full h-full rounded-full" 
                      style={{ background: 'linear-gradient(180deg, #535353 0%, #3f7700 100%)' }} 
                    />
                  </div>
                  <div className="space-y-6 sm:space-y-8 lg:space-y-10 xl:space-y-12 relative pl-10 lg:pl-12">
                    <div className="flex gap-4 sm:gap-6 lg:gap-8 items-start">
                      <div className="flex-shrink-0 w-6 h-6 rounded-full bg-white flex items-center justify-center text-[14px] text-black font-medium z-10 mt-1">
                        1
                      </div>
                      <div className="flex-1">
                        <h3 className="text-base sm:text-lg lg:text-xl xl:text-[22px] font-medium text-white mb-2 sm:mb-4">
                          Flexible Rental Periods
                        </h3>
                        <p className="text-sm sm:text-base lg:text-lg xl:text-[22px] text-white/80 leading-[1.5]">
                          Choose between daily, exam-week, or full-semester rental durations. Both parties agree on return dates before handover.
                        </p>
                      </div>
                    </div>

                    <div className="flex gap-4 sm:gap-6 lg:gap-8 items-start">
                      <div className="flex-shrink-0 w-6 h-6 rounded-full bg-white flex items-center justify-center text-[14px] text-black font-medium z-10 mt-1">
                        2
                      </div>
                      <div className="flex-1">
                        <h3 className="text-base sm:text-lg lg:text-xl xl:text-[22px] font-medium text-white mb-2 sm:mb-4">
                          Damage & Return Protection
                        </h3>
                        <p className="text-sm sm:text-base lg:text-lg xl:text-[22px] text-white/80 leading-[1.5]">
                          Items are inspected together during handover. Automatic return reminders ensure textbook returns before semester exams begin.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Tab 3: Campus Guidelines */}
            <div 
              className={`p-6 sm:p-10 lg:p-12 xl:p-16 pt-20 sm:pt-24 lg:pt-28 xl:pt-32 absolute inset-0 transition-all duration-500 ${
                activeTab === 3 
                  ? 'opacity-100 z-10 translate-x-0 pointer-events-auto' 
                  : 'opacity-0 z-0 translate-x-8 pointer-events-none'
              }`}
            >
              <div className="absolute top-[50%] left-[80%] lg:top-[70%] lg:left-[70%] -translate-x-1/2 -translate-y-1/4 w-40 h-40 sm:w-60 sm:h-60 lg:w-80 lg:h-80 pointer-events-none">
                <img 
                  alt="Starburst pattern" 
                  src="/images/starburst-mask.png" 
                  onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.style.display = 'none'; }}
                  className="w-full h-full object-contain filter brightness-125 saturate-150 -rotate-12 opacity-40" 
                />
              </div>

              <div className="flex flex-col h-full">
                <h2 className="text-2xl sm:text-3xl lg:text-[42px] xl:text-[56px] font-medium leading-[1.15] tracking-[-1.5px] text-white mb-6 sm:mb-8 lg:mb-10">
                  Our Community Commitments
                </h2>

                <div className="relative flex-1 flex flex-col justify-center">
                  <div className="absolute inset-x-0 top-[12px] sm:top-[14px] lg:top-[16px] h-[4px] pointer-events-none hidden lg:block">
                    <div className="w-full h-full bg-off-white/20 rounded-full" />
                  </div>
                  <div className="absolute left-[11px] sm:left-[13px] top-0 bottom-0 w-[4px] pointer-events-none lg:hidden">
                    <div className="w-full h-full bg-off-white/20 rounded-full" />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-1 lg:grid-cols-5 gap-4 sm:gap-5 lg:gap-6 relative z-10">
                    <div className="flex flex-row lg:flex-col items-center lg:text-center text-left group gap-3 lg:gap-0">
                      <div className="w-6 h-6 sm:w-7 sm:h-7 lg:w-8 lg:h-8 rounded-full border-4 border-black flex-shrink-0 lg:mb-3 sm:lg:mb-4 group-hover:scale-110 transition-all duration-300 bg-[#70D100]" />
                      <span className="text-xs sm:text-sm lg:text-[15px] text-white leading-[1.4] font-medium lg:max-w-[200px]">
                        100% verified SRM student community
                      </span>
                    </div>

                    <div className="flex flex-row lg:flex-col items-center lg:text-center text-left group gap-3 lg:gap-0">
                      <div className="w-6 h-6 sm:w-7 sm:h-7 lg:w-8 lg:h-8 rounded-full border-4 border-black flex-shrink-0 lg:mb-3 sm:lg:mb-4 group-hover:scale-110 transition-all duration-300 bg-[#70D100]" />
                      <span className="text-xs sm:text-sm lg:text-[15px] text-white leading-[1.4] font-medium lg:max-w-[200px]">
                        Zero delivery fees—all pickups happen on campus
                      </span>
                    </div>

                    <div className="flex flex-row lg:flex-col items-center lg:text-center text-left group gap-3 lg:gap-0">
                      <div className="w-6 h-6 sm:w-7 sm:h-7 lg:w-8 lg:h-8 rounded-full border-4 border-black flex-shrink-0 lg:mb-3 sm:lg:mb-4 group-hover:scale-110 transition-all duration-300 bg-[#70D100]" />
                      <span className="text-xs sm:text-sm lg:text-[15px] text-white leading-[1.4] font-medium lg:max-w-[200px]">
                        Fair student-first pricing guidelines
                      </span>
                    </div>

                    <div className="flex flex-row lg:flex-col items-center lg:text-center text-left group gap-3 lg:gap-0">
                      <div className="w-6 h-6 sm:w-7 sm:h-7 lg:w-8 lg:h-8 rounded-full border-4 border-black flex-shrink-0 lg:mb-3 sm:lg:mb-4 group-hover:scale-110 transition-all duration-300 bg-[#70D100]" />
                      <span className="text-xs sm:text-sm lg:text-[15px] text-white leading-[1.4] font-medium lg:max-w-[200px]">
                        Transparent student ratings & peer reviews
                      </span>
                    </div>

                    <div className="flex flex-row lg:flex-col items-center lg:text-center text-left group gap-3 lg:gap-0">
                      <div className="w-6 h-6 sm:w-7 sm:h-7 lg:w-8 lg:h-8 rounded-full border-4 border-black flex-shrink-0 lg:mb-3 sm:lg:mb-4 group-hover:scale-110 transition-all duration-300 bg-[#70D100]" />
                      <span className="text-xs sm:text-sm lg:text-[15px] text-white leading-[1.4] font-medium lg:max-w-[200px]">
                        Dedicated SRM campus support desk
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Need Help Listing Your Gear? */}
      <section className="py-12 sm:py-16 lg:py-32 bg-off-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="grid lg:grid-cols-2 gap-8 sm:gap-12 lg:gap-20">
            <div>
              <h2 className="text-2xl sm:text-3xl md:text-4xl lg:text-[64px] font-medium leading-tight tracking-[-1px] sm:tracking-[-2px] lg:tracking-[-2.56px] text-black mb-4 sm:mb-6 lg:mb-8">
                Need help listing your gear?
              </h2>
              <p className="text-sm sm:text-base lg:text-xl text-black leading-relaxed">
                Whether you're selling semester textbooks, renting out your camera or cycle, or looking for specific lab coat sizes, our campus team is here to help you get started!
              </p>
            </div>

            <div>
              <form onSubmit={handleSubmit} className="space-y-3 sm:space-y-4">
                {formError && (
                  <div className="p-4 bg-red-500/10 border border-red-500/40 text-red-700 rounded-xl text-sm font-medium">
                    {formError}
                  </div>
                )}
                {formSubmitted && (
                  <div className="p-4 bg-[#70D100]/20 border border-[#70D100] text-black rounded-xl text-sm font-medium">
                    Email draft opened for support@srmart.in! Send the email in your mail app to reach SRMART support.
                  </div>
                )}
                <input 
                  type="text" 
                  placeholder="Full Name" 
                  value={supportName}
                  onChange={(e) => setSupportName(e.target.value)}
                  required 
                  className="w-full bg-white border border-dark-grey/20 rounded-xl sm:rounded-2xl px-4 sm:px-6 py-2.5 sm:py-3 text-base sm:text-lg text-black placeholder:text-dark-grey outline-none focus:border-[#70D100] transition-colors"
                />
                <input 
                  type="email" 
                  placeholder="SRM Work Email (@srmist.edu.in)" 
                  value={supportEmail}
                  onChange={(e) => setSupportEmail(e.target.value)}
                  required 
                  className="w-full bg-white border border-dark-grey/20 rounded-xl sm:rounded-2xl px-4 sm:px-6 py-2.5 sm:py-3 text-base sm:text-lg text-black placeholder:text-dark-grey outline-none focus:border-[#70D100] transition-colors"
                />
                <input 
                  type="text" 
                  placeholder="Department / Hostel Block (e.g. CTech / Paari)" 
                  value={supportDept}
                  onChange={(e) => setSupportDept(e.target.value)}
                  required 
                  className="w-full bg-white border border-dark-grey/20 rounded-xl sm:rounded-2xl px-4 sm:px-6 py-2.5 sm:py-3 text-base sm:text-lg text-black placeholder:text-dark-grey outline-none focus:border-[#70D100] transition-colors"
                />
                <div className="bg-white border border-dark-grey/20 rounded-xl sm:rounded-2xl relative">
                  <textarea 
                    placeholder="Tell us about the item you want to sell/rent or query" 
                    value={supportMessage}
                    onChange={(e) => setSupportMessage(e.target.value)}
                    rows="5" 
                    required 
                    className="w-full p-4 sm:p-6 text-base sm:text-lg text-black rounded-xl sm:rounded-2xl placeholder:text-dark-grey outline-none resize-none bg-transparent sm:pr-24 focus:outline-none"
                  />
                  <div className="px-4 sm:px-6 pb-4 sm:pb-6 sm:absolute sm:bottom-0 sm:right-0 sm:p-4">
                    <button 
                      type="submit" 
                      className="inline-flex items-center gap-2 font-medium text-sm leading-normal whitespace-nowrap transition-colors bg-[#111] text-white px-4 py-2 rounded-[39px] hover:bg-[#111]/90 uppercase w-full sm:w-auto justify-center cursor-pointer"
                    >
                      Submit
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
