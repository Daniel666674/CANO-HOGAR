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
    <div className="card" style={{ maxWidth: 360, margin: "10vh auto" }}>
      <h1>Inventario</h1>
      {error && <p className="error">Contraseña incorrecta.</p>}
      <form action={login} className="grid" style={{ gridTemplateColumns: "1fr" }}>
        <label>Contraseña<input name="password" type="password" required autoFocus /></label>
        <button>Entrar</button>
      </form>
    </div>
  );
}
