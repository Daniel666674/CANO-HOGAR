import { redirect } from "next/navigation";
import { currentUser } from "@/lib/session";
import { changePassword } from "@/lib/account-actions";
import { MIN_PASSWORD } from "@/lib/password";
import { one, type SP } from "@/lib/params";
import { logout } from "@/app/actions";

export const dynamic = "force-dynamic";

/** Shown right after signing in with a password an administrator set: nothing else opens until it's replaced. */
export default async function ForcedPassword({ searchParams }: { searchParams: SP }) {
  const me = await currentUser();
  if (!me) redirect("/login");
  if (!me.mustChangePassword) redirect("/account");
  const error = one((await searchParams).error);
  return (
    <div className="login">
      <div className="card" style={{ maxWidth: 440, width: "100%" }}>
        <h1>Crea tu contraseña</h1>
        <p className="muted">Hola, {me.name.split(" ")[0]}. La contraseña que usaste fue asignada por un administrador (o es la inicial). Para proteger la información de Cano Hogar, crea una nueva que solo tú conozcas.</p>
        {error && <div className="flash error" role="alert">{error}</div>}
        <form action={changePassword} className="fields" style={{ gridTemplateColumns: "1fr" }}>
          <input type="hidden" name="forced" value="1" />
          <input type="hidden" name="username" value={me.username} autoComplete="username" />
          <label>Contraseña actual (la que te dieron)<input name="current" type="password" required autoComplete="current-password" /></label>
          <label>Nueva contraseña<input name="next" type="password" minLength={MIN_PASSWORD} required autoComplete="new-password" /></label>
          <label>Repite la nueva<input name="again" type="password" minLength={MIN_PASSWORD} required autoComplete="new-password" /></label>
          <button>Guardar y entrar</button>
        </form>
        <ul className="plain small muted" style={{ marginTop: 12 }}>
          <li>Mínimo {MIN_PASSWORD} caracteres. Una frase corta funciona muy bien: «cobijas azules en bodega 7».</li>
          <li>Que no contenga tu nombre ni tu usuario, ni sea una contraseña común.</li>
          <li>No la compartas ni la anotes donde otros la vean.</li>
        </ul>
        <form action={logout}><button className="link small">Salir</button></form>
      </div>
    </div>
  );
}
