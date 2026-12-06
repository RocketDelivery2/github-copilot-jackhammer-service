// .NET Framework 4.8 Windows-only offline role-token probe. No provider or logon secrets.
using System;
using System.IO;
using System.IO.Pipes;
using System.Diagnostics;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;

public static class RolePipe099 {
    static void Validate(string pipe, string challenge) {
        if (!System.Text.RegularExpressions.Regex.IsMatch(pipe ?? "", "\\Ajh099-[a-f0-9]{32}\\z") ||
            !System.Text.RegularExpressions.Regex.IsMatch(challenge ?? "", "\\A[a-f0-9]{64}\\z")) throw new InvalidOperationException("Invalid probe binding");
    }
    static void VerifyToken(WindowsIdentity id, string sid) {
        if (id == null || id.User == null || id.User.Value != sid || !id.IsAuthenticated || id.IsAnonymous || id.IsGuest || id.IsSystem ||
            new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator)) throw new InvalidOperationException("Role token rejected");
        if (id.Groups == null) throw new InvalidOperationException("No groups");
        foreach (IdentityReference g in id.Groups) if (g.Value == "S-1-5-32-544" || g.Value == "S-1-5-2") throw new InvalidOperationException("Privileged or network token");
    }
    static byte[] Frame(string pipe,string challenge,string sid) { return Encoding.ASCII.GetBytes("jackhammer:099:role-probe\0"+pipe+"\0"+challenge+"\0"+sid); }
    static int Remaining(Stopwatch watch,int limit) { long left=limit-watch.ElapsedMilliseconds; if(left<=0) throw new TimeoutException("Role probe deadline"); return (int)left; }
    static void Await(Task task,Stopwatch watch,int limit) { if(!task.Wait(Remaining(watch,limit))) throw new TimeoutException("Role probe deadline"); task.GetAwaiter().GetResult(); }
    static byte[] Read(PipeStream s,int count,Stopwatch watch,int limit) {
        byte[] b=new byte[count]; int n=0;
        while(n<count) { Task<int> t=s.ReadAsync(b,n,count-n); Await(t,watch,limit); int k=t.Result; if(k==0) throw new EndOfStreamException(); n+=k; }
        return b;
    }
    static RSACryptoServiceProvider Rsa() { var r=new RSACryptoServiceProvider(2048,new CspParameters(24){Flags=CspProviderFlags.CreateEphemeralKey}); r.PersistKeyInCsp=false; return r; }
    static string Hash(byte[] b) { using(var sha=SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(b)).Replace("-","").ToLowerInvariant(); }
    // Returns the public-key hash ONLY after observing the client token and verifying its fresh challenge signature.
    public static string Observe(string pipe,string challenge,string sid) {
        Validate(pipe,challenge); var role=new SecurityIdentifier(sid); var admin=new SecurityIdentifier("S-1-5-32-544");
        var security=new PipeSecurity(); security.SetAccessRuleProtection(true,false);
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier("S-1-5-2"),PipeAccessRights.FullControl,AccessControlType.Deny));
        security.AddAccessRule(new PipeAccessRule(admin,PipeAccessRights.FullControl,AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier("S-1-5-18"),PipeAccessRights.FullControl,AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(role,PipeAccessRights.ReadWrite,AccessControlType.Allow));
        using(var server=new NamedPipeServerStream(pipe,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous,4096,4096,security)) {
            var watch=Stopwatch.StartNew(); const int limit=120000;
            var connected=server.BeginWaitForConnection(null,null);
            using(var handle=connected.AsyncWaitHandle) { if(!handle.WaitOne(Remaining(watch,limit))) throw new TimeoutException("Role connection deadline"); server.EndWaitForConnection(connected); }
            byte[] sizes=Read(server,8,watch,limit); int pubSize=BitConverter.ToInt32(sizes,0),sigSize=BitConverter.ToInt32(sizes,4);
            if(pubSize!=276 || sigSize!=256) throw new InvalidDataException("Invalid role proof size");
            byte[] pub=Read(server,pubSize,watch,limit), sig=Read(server,sigSize,watch,limit);
            // The identity is taken from the kernel impersonation token, never the message.
            server.RunAsClient(delegate { using(var id=WindowsIdentity.GetCurrent(true)) VerifyToken(id,sid); });
            using(var rsa=Rsa()) { rsa.ImportCspBlob(pub); if(!rsa.PublicOnly || rsa.KeySize!=2048 || !rsa.VerifyData(Frame(pipe,challenge,sid),CryptoConfig.MapNameToOID("SHA256"),sig)) throw new CryptographicException("Invalid role proof"); }
            Await(server.WriteAsync(new byte[]{1},0,1),watch,limit); Remaining(watch,limit); return Hash(pub);
        }
    }
    // Only newly generated synthetic key bytes enter DPAPI. No saved role passwords or vaults.
    public static void Respond(string pipe,string challenge,string sid) {
        Validate(pipe,challenge); using(var id=WindowsIdentity.GetCurrent()) VerifyToken(id,sid);
        byte[] frame=Frame(pipe,challenge,sid), plain=null, cipher=null, recovered=null;
        try {
            byte[] pub,sig;
            using(var rsa=Rsa()) { plain=rsa.ExportCspBlob(true); cipher=ProtectedData.Protect(plain,frame,DataProtectionScope.CurrentUser); }
            Array.Clear(plain,0,plain.Length); plain=null;
            recovered=ProtectedData.Unprotect(cipher,frame,DataProtectionScope.CurrentUser);
            using(var rsa=Rsa()) { rsa.ImportCspBlob(recovered); pub=rsa.ExportCspBlob(false); sig=rsa.SignData(frame,CryptoConfig.MapNameToOID("SHA256")); }
            if(pub.Length!=276 || sig.Length!=256) throw new CryptographicException("Unexpected role proof size");
            byte[] packet=new byte[8+pub.Length+sig.Length]; Buffer.BlockCopy(BitConverter.GetBytes(pub.Length),0,packet,0,4); Buffer.BlockCopy(BitConverter.GetBytes(sig.Length),0,packet,4,4); Buffer.BlockCopy(pub,0,packet,8,pub.Length); Buffer.BlockCopy(sig,0,packet,8+pub.Length,sig.Length);
            using(var client=new NamedPipeClientStream(".",pipe,PipeDirection.InOut,PipeOptions.Asynchronous,TokenImpersonationLevel.Impersonation)) {
                var watch=Stopwatch.StartNew(); client.Connect(10000); Await(client.WriteAsync(packet,0,packet.Length),watch,15000); if(Read(client,1,watch,15000)[0]!=1) throw new IOException("Role observation not acknowledged");
            }
        } finally { if(plain!=null) Array.Clear(plain,0,plain.Length); if(cipher!=null) Array.Clear(cipher,0,cipher.Length); if(recovered!=null) Array.Clear(recovered,0,recovered.Length); }
    }
}
