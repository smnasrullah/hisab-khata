# Hisab Khata (Python + Supabase + Vercel)

দৈনিক, মাসিক ও বার্ষিক আয়-ব্যয়ের হিসাব। Design ও সব feature আগের মতোই, শুধু ভেতরে **Python (Flask)**, ডাটাবেস **Supabase (PostgreSQL)**, হোস্টিং **Vercel**।

## শুরু করার আগে জেনে নিন (ফ্রি প্ল্যানের শর্ত)
- **Supabase:** টানা ১ সপ্তাহ ব্যবহার না হলে project *Paused* হয়ে যায়। ডাটা মোছে না, Supabase dashboard থেকে *Restore* চাপলেই চালু হয়। ফ্রি প্ল্যানে **automatic backup নেই**, ডাটাবেসের সীমা ৫০০ MB (ব্যক্তিগত হিসাবের জন্য অনেক বেশি)।
- **Vercel Hobby:** শুধু **ব্যক্তিগত, অ-ব্যবসায়িক** ব্যবহারের জন্য। ব্যবসার হিসাব রাখলে paid plan লাগবে।

যা লাগবে: একটি ইমেইল আর ব্রাউজার (কম্পিউটার হলে সুবিধা)। কোনো ডোমেইন বা সফটওয়্যার কেনা লাগবে না। সময় আনুমানিক ২০–৩০ মিনিট।

---

## ধাপ ১: Supabase-এ ডাটাবেস বানান
1. https://supabase.com → *Start your project* → account খুলুন
2. *New project*
   - Name: `hisab-khata`
   - **Database Password:** শুধু **ইংরেজি অক্ষর ও সংখ্যা** দিয়ে লম্বা পাসওয়ার্ড দিন (`@ # / :` দেবেন না)। লিখে রাখুন।
   - Region: **South Asia (Mumbai)**
   - Plan: Free
3. project তৈরি হওয়া পর্যন্ত অপেক্ষা করুন

## ধাপ ২: ডাটাবেসের ঠিকানা (connection string) নিন
1. project-এর উপরে **Connect** বাটন চাপুন
2. **Transaction pooler** বাছুন (port **6543**)। *Direct connection* নেবেন না, Vercel থেকে সেটা কাজ করে না।
3. ঠিকানাটি copy করুন। দেখতে এমন:
   `postgresql://postgres.abcdxyz:[YOUR-PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:6543/postgres`
4. `[YOUR-PASSWORD]` অংশটি (বন্ধনী `[ ]` সহ) মুছে ধাপ ১-এর পাসওয়ার্ড বসান। Notepad-এ রেখে দিন।

টেবিল আপনাকে বানাতে হবে না, ধাপ ৫-এ নিজে থেকে তৈরি হবে।

## ধাপ ৩: GitHub-এ ফাইল তুলুন
Vercel সাধারণত GitHub থেকে ফাইল নেয়।
1. https://github.com → account খুলুন
2. উপরে **+** → *New repository* → নাম `hisab-khata` → **Private** বাছুন → *Create repository*
3. পাতার *uploading an existing file* লিংকে চাপুন
4. zip ফাইলটি আপনার কম্পিউটারে **Extract** করুন, `hisab-khata-vercel` ফোল্ডারের **ভিতরে** ঢুকুন, সব কিছু select করে (`public` ও `templates` ফোল্ডার সহ) GitHub পাতায় টেনে ছাড়ুন
5. *Commit changes* চাপুন

যাচাই: repository খুললেই `app.py`, `requirements.txt`, `vercel.json` সরাসরি দেখা যাবে (অন্য কোনো ফোল্ডারের ভিতরে নয়), আর `public` ও `templates` ফোল্ডার থাকবে।

## ধাপ ৪: Vercel-এ হোস্ট করুন
1. https://vercel.com → *Sign Up* → **Continue with GitHub** → Hobby plan
2. **Add New → Project** → `hisab-khata` repository-র পাশে *Import* (না দেখালে GitHub access দিন)
3. Framework Preset: **Flask** (নিজে থেকেই ধরবে)। অন্য settings বদলাবেন না।
4. **Environment Variables**-এ এই চারটি যোগ করুন:

| Name | Value |
|---|---|
| `DATABASE_URL` | ধাপ ২-এর পুরো ঠিকানা (পাসওয়ার্ড বসানো) |
| `SECRET_KEY` | এলোমেলো অক্ষর ও সংখ্যা, কমপক্ষে ৪০টি। কারো সাথে শেয়ার করবেন না |
| `SETUP_KEY` | আপনার পছন্দের গোপন শব্দ, কমপক্ষে ৮ অক্ষর |
| `APP_TIMEZONE` | `Asia/Dhaka` |

5. **Deploy** চাপুন। শেষ হলে একটি ঠিকানা পাবেন, যেমন `https://hisab-khata-xyz.vercel.app`

## ধাপ ৫: account তৈরি করুন
Deploy হওয়ার সাথে সাথেই `https://আপনার-ঠিকানা.vercel.app/setup` খুলুন।
- Setup key: `SETUP_KEY`-তে যা দিয়েছেন
- আপনার নাম, ইমেইল, পাসওয়ার্ড (কমপক্ষে ৮ অক্ষর)
- **Install** চাপুন, তারপর **Log in**

account একবার তৈরি হলে setup পাতা বন্ধ হয়ে যায়।

## ধাপ ৬: শুরুতে করে নিন
1. *Settings* → Total monthly budget
2. *Categories & budget* → খাত অনুযায়ী বাজেট
3. *Regular costs* → বাসা ভাড়া, নেট বিল ইত্যাদি
4. আগে থেকে হাতে টাকা থাকলে *Income → Balance setup*-এ opening balance
5. মোবাইলে ব্রাউজারের মেনু থেকে **Add to Home screen**

---

## প্রতিদিনের ব্যবহার
- **Income:** কোন খাত থেকে টাকা এলো বাছুন → অংক লিখুন → *Add income*
- **Balance:** `আগের জমা + আয় − খরচ`। সব পাতার উপরে দেখা যায়, খরচ লেখার সাথে সাথে বদলায়
- **Daily entry** (মোবাইলে **+**): কাজের নাম → Enter → টাকা → Enter। **নিজে থেকে সেভ** হয়। ইন্টারনেট না থাকলে লেখা ব্রাউজারে থাকে, লাইন ফিরলে সেভ হয়
- **Calendar:** প্রতিদিনের খরচ; তারিখে চাপ দিলে সেই দিনের পাতা খোলে
- **মাস শেষে:** *Monthly audit* → টিক দিন → *Close month* → *Print*
- **Print / PDF:** *Print* চেপে প্রিন্টার বা *Save as PDF*

## ব্যাকআপ (মাসে অন্তত একবার)
- *Settings → Download CSV* (Excel-এ খোলে)। ফ্রি প্ল্যানে এটাই আপনার backup।
- চাইলে Supabase → *Table Editor* থেকে প্রতিটি টেবিল আলাদা করে CSV export করতে পারেন

## পাসওয়ার্ড ভুলে গেলে
1. Vercel → project → *Settings → Environment Variables* → `RESET_PASSWORD` = `1` যোগ করুন
2. *Deployments* → সর্বশেষটির **⋯** মেনু → **Redeploy**
3. `/setup` খুলে `SETUP_KEY`, ইমেইল ও নতুন পাসওয়ার্ড দিন
4. **`RESET_PASSWORD` variable মুছে আবার Redeploy করুন**

## পরে কোনো ফাইল বদলালে
GitHub-এ নতুন ফাইল upload করলেই Vercel নিজে থেকে আবার deploy করে। Environment variable বদলালে হাতে *Redeploy* করতে হয়। ডাটা Supabase-এ থাকে, deploy করলে মোছে না।

## সমস্যা হলে
| যা দেখছেন | কী করবেন |
|---|---|
| "environment variables are not set" | ধাপ ৪-এর variable গুলো যোগ করে Redeploy করুন |
| "password … is wrong" / "Could not connect" | `DATABASE_URL` আবার বসান। `[ ]` বাদ গেছে কিনা, পাসওয়ার্ডে বিশেষ চিহ্ন আছে কিনা দেখুন |
| "direct connection" | ধাপ ২ থেকে **Transaction pooler** (6543) ঠিকানা নিন |
| "Cannot reach the database" | Supabase project *Paused* হয়েছে কিনা দেখে *Restore* চাপুন |
| Setup key is wrong | `SETUP_KEY` বদলালে Redeploy করেছেন কিনা দেখুন |
| অন্য কোনো error বা 404 | Vercel → project → *Logs* দেখুন। GitHub-এ `app.py` একদম উপরে আছে কিনা দেখুন |

## নিরাপত্তা
- `DATABASE_URL`, `SECRET_KEY`, `SETUP_KEY` কাউকে দেবেন না, GitHub-এ কোনো ফাইলে লিখবেন না
- সব টেবিলে **Row Level Security** চালু করা হয়, তাই Supabase-এর public API দিয়ে কেউ ডাটা পড়তে পারে না। এটা বন্ধ করবেন না
- এই অ্যাপের জন্য **আলাদা, নতুন** Supabase project ব্যবহার করুন

## নিজের কম্পিউটারে চালিয়ে দেখা (ঐচ্ছিক)
```
pip install -r requirements.txt
copy env.example .env      (Mac/Linux: cp env.example .env)  তারপর .env-এ মান বসান
python dev.py              http://127.0.0.1:5000
```

## ফাইলগুলো
| ফাইল | কাজ |
|---|---|
| `app.py` | ওয়েব সার্ভার (Flask) |
| `actions.py` | আয়, ব্যয়, রিপোর্ট, অডিটের সব হিসাব |
| `db.py`, `common.py` | ডাটাবেস সংযোগ ও সাধারণ সাহায্যকারী |
| `setup_page.py` | `/setup` পাতা |
| `schema.sql` | টেবিলের গঠন |
| `templates/`, `public/assets/` | পাতা, design ও ব্রাউজারের কোড |
