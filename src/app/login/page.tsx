import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { COOKIE, makeSessionToken } from "@/lib/auth";

async function login(formData: FormData) {
  "use server";
  if (formData.get("password") !== process.env.APP_PASSWORD) redirect("/login?error=1");
  (await cookies()).set(COOKIE, await makeSessionToken(), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 30 });
  redirect("/");
}

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <div className="login"><div className="card">
      <h1 style={{ marginBottom: 14 }}>Inventario Cano Hogar</h1>
      {error && <div className="flash error" role="alert">Contraseña incorrecta.</div>}
      <form action={login} className="fields" style={{ gridTemplateColumns: "1fr" }}>
        <label>Contraseña<input name="password" type="password" required autoFocus /></label>
        <button>Entrar</button>
      </form>
    </div></div>
  );
}
