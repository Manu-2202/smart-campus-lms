import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { GraduationCap } from "lucide-react";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { send } from "../lib/api";
import { FormInput, PasswordInput } from "../components/FormFields";

const schema = z.object({
  email: z.string().email("Enter a valid email"),
  password: z.string().min(1, "Password required"),
});

export default function Login() {
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const qc = useQueryClient();
  const [err, setErr] = useState("");
  const replacedReason = sp.get("reason") === "replaced";
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
  });

  return (
    <div className="grid min-h-screen place-items-center bg-[#FAFAFA] p-4 dark:bg-[#09090B]">
      <div className="animate-scale-in w-full max-w-[380px] space-y-6">
        <div className="flex flex-col items-center text-center">
          <div className="mb-3 grid h-10 w-10 place-items-center rounded-xl bg-indigo-600 text-white shadow-sm">
            <GraduationCap size={20} />
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-white">Sign in to Smart Campus</h1>
          <p className="mt-1 text-xs text-zinc-500">Enterprise Online Examinations &amp; Virtual Interviews</p>
        </div>

        {replacedReason && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/60 dark:text-amber-200">
            You were signed out because this account logged in from another device. Each user can stay signed in on one device at a time.
          </div>
        )}

        <form
          className="card space-y-4 p-6"
          onSubmit={handleSubmit(async v => {
            setErr("");
            try {
              await send("/auth/login", v);
              await qc.invalidateQueries({ queryKey: ["me"] });
              const next = sp.get("next");
              nav(next && next.startsWith("/") ? next : "/");
            } catch (e: any) {
              setErr(e.message);
            }
          })}
        >
          <FormInput
            label="Work or Campus Email"
            placeholder="name@campus.edu"
            autoComplete="username"
            error={errors.email?.message}
            {...register("email")}
          />
          <PasswordInput
            label="Password"
            placeholder="••••••••••••"
            autoComplete="current-password"
            error={errors.password?.message}
            {...register("password")}
          />

          {err && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-300">
              {err}
            </div>
          )}

          <button className="btn w-full !py-2.5 text-[13px] font-semibold" disabled={isSubmitting}>
            {isSubmitting ? "Signing in…" : "Continue"}
          </button>
        </form>

        <p className="text-center text-[11px] text-zinc-400">
          Role-based multi-tenant platform · Webcam AI Proctoring
        </p>
      </div>
    </div>
  );
}
