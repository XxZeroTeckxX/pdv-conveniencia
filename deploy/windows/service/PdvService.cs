// PDVConveniencia.exe: serviço do Windows que mantém o servidor do PDV (Node) rodando.
// Compilado pelo csc.exe do .NET Framework 4 (C# 5), que já vem no Windows.
//
// O que ele garante:
//   - Sobe o Node com o servidor e o reinicia se cair (2 s, 5 s, 10 s, depois a cada 30 s).
//   - Ao parar: pede ao Node para encerrar ("stop" na entrada padrão), espera até 15 s para
//     terminar as gravações e só então força.
//   - Job Object com "matar ao fechar": se o serviço morrer por qualquer motivo, o Windows
//     encerra o Node junto. Nunca sobra processo Node órfão.
//   - Log em arquivo, com rotação (o atual e mais 5 antigos, de até 5 MB), na pasta de dados.
//
// Uso:
//   PDVConveniencia.exe --node <node.exe> --main <main.mjs> --config <config.json>
//                       --logs <pasta> [--console] [--teste-pausa-ao-sair <ms>]
//   --console roda no terminal, sem ser serviço (para testes): "stop" na entrada encerra.
//   --teste-pausa-ao-sair só serve aos testes: pausa o supervisor logo depois que o Node
//     termina sozinho, para reproduzir a corrida com uma parada pedida ao mesmo tempo.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Text;
using System.Threading;

namespace PdvConveniencia
{
    internal sealed class Options
    {
        public string Node;
        public string Main;
        public string Config;
        public string Logs;
        public bool Console;
        public int TestPauseOnExitMs;

        public static Options Parse(string[] args)
        {
            Options options = new Options();
            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i];
                string next = i + 1 < args.Length ? args[i + 1] : null;
                if (arg == "--node") { options.Node = next; i++; }
                else if (arg == "--main") { options.Main = next; i++; }
                else if (arg == "--config") { options.Config = next; i++; }
                else if (arg == "--logs") { options.Logs = next; i++; }
                else if (arg == "--console") { options.Console = true; }
                else if (arg == "--teste-pausa-ao-sair") { options.TestPauseOnExitMs = int.Parse(next ?? "0"); i++; }
            }
            if (string.IsNullOrEmpty(options.Node) || string.IsNullOrEmpty(options.Main) ||
                string.IsNullOrEmpty(options.Config) || string.IsNullOrEmpty(options.Logs))
            {
                throw new ArgumentException(
                    "Uso: PDVConveniencia.exe --node <node.exe> --main <main.mjs> " +
                    "--config <config.json> --logs <pasta> [--console]");
            }
            return options;
        }
    }

    /// <summary>
    /// Log em arquivo com rotação por tamanho (o atual e mais 5 antigos, de até 5 MB cada).
    /// Seguro para várias threads.
    /// </summary>
    internal sealed class RotatingLog
    {
        private const long MaxBytes = 5L * 1024 * 1024;
        private const int KeepFiles = 5;
        private readonly object sync = new object();
        private readonly string directory;
        private readonly string path;
        private readonly bool echo;
        private DateTime nextRotationAttempt = DateTime.MinValue;

        public RotatingLog(string directory, bool echo)
        {
            this.directory = directory;
            this.path = Path.Combine(directory, "servico.log");
            this.echo = echo;
            Directory.CreateDirectory(directory);
        }

        public void Write(string message)
        {
            string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + "  " + message;
            lock (sync)
            {
                try
                {
                    RotateIfNeeded();
                }
                catch (Exception)
                {
                    // Não deu para girar (ex.: alguém acompanhando o log com o arquivo aberto):
                    // tenta de novo daqui a 1 minuto e, enquanto isso, continua escrevendo no
                    // arquivo atual. Antes, a linha se perdia e cada linha nova apagava
                    // mais um arquivo antigo.
                    nextRotationAttempt = DateTime.UtcNow.AddMinutes(1);
                }
                try
                {
                    File.AppendAllText(path, line + Environment.NewLine, new UTF8Encoding(false));
                }
                catch (Exception)
                {
                    // Sem log não é motivo para derrubar o servidor.
                }
                if (echo) System.Console.WriteLine(line);
            }
        }

        private string Numbered(int index)
        {
            return Path.Combine(directory, "servico." + index + ".log");
        }

        private void RotateIfNeeded()
        {
            if (DateTime.UtcNow < nextRotationAttempt) return;
            string pending = Path.Combine(directory, "servico.girando.log");
            // Sobra de uma rotação que não terminou: termina antes de qualquer outra coisa.
            if (File.Exists(pending)) ShiftOldFiles(pending);
            FileInfo info = new FileInfo(path);
            if (!info.Exists || info.Length < MaxBytes) return;
            // Primeiro tira o arquivo atual do lugar. Se ele estiver aberto por outro programa,
            // a falha acontece aqui, antes de mexer nos antigos.
            File.Move(path, pending);
            ShiftOldFiles(pending);
        }

        /// <summary>
        /// Desloca servico.N.log para N+1 (o mais velho sai) e põe `pending` como servico.1.log.
        /// O mais velho só é apagado na hora de outro ocupar o lugar dele: se um deslocamento
        /// falhar, as tentativas seguintes não vão apagando o histórico.
        /// </summary>
        private void ShiftOldFiles(string pending)
        {
            for (int i = KeepFiles - 1; i >= 1; i--)
            {
                string from = Numbered(i);
                if (!File.Exists(from)) continue;
                string to = Numbered(i + 1);
                if (File.Exists(to)) File.Delete(to);
                File.Move(from, to);
            }
            File.Move(pending, Numbered(1));
        }
    }

    /// <summary>Job Object que encerra todos os processos dele quando o serviço fecha.</summary>
    internal static class KillOnCloseJob
    {
        private const int JobObjectExtendedLimitInformation = 9;
        private const uint JobObjectLimitKillOnJobClose = 0x2000;

        [StructLayout(LayoutKind.Sequential)]
        private struct BasicLimitInformation
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IoCounters
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ExtendedLimitInformation
        {
            public BasicLimitInformation BasicLimitInformation;
            public IoCounters IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr attributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        /// <summary>
        /// Põe o próprio serviço num Job "matar ao fechar". Os processos que ele criar depois
        /// (o Node) entram no mesmo Job automaticamente. O handle fica aberto até o serviço
        /// terminar; aí o Windows encerra o que restar no Job.
        /// </summary>
        public static IntPtr AttachCurrentProcess()
        {
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) throw new InvalidOperationException("CreateJobObject falhou: " + Marshal.GetLastWin32Error());
            ExtendedLimitInformation info = new ExtendedLimitInformation();
            info.BasicLimitInformation.LimitFlags = JobObjectLimitKillOnJobClose;
            int size = Marshal.SizeOf(typeof(ExtendedLimitInformation));
            IntPtr buffer = Marshal.AllocHGlobal(size);
            try
            {
                Marshal.StructureToPtr(info, buffer, false);
                if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, buffer, (uint)size))
                    throw new InvalidOperationException("SetInformationJobObject falhou: " + Marshal.GetLastWin32Error());
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
            if (!AssignProcessToJobObject(job, Process.GetCurrentProcess().Handle))
                throw new InvalidOperationException("AssignProcessToJobObject falhou: " + Marshal.GetLastWin32Error());
            return job;
        }
    }

    /// <summary>Mantém o Node rodando: inicia, reinicia se cair e encerra de forma limpa.</summary>
    internal sealed class Supervisor
    {
        private static readonly int[] RestartDelaysSeconds = { 2, 5, 10, 30 };
        private static readonly TimeSpan StableRun = TimeSpan.FromMinutes(10);
        private const int GracefulStopMilliseconds = 15000;

        private readonly Options options;
        private readonly RotatingLog log;
        private readonly object sync = new object();
        private readonly ManualResetEvent stopRequested = new ManualResetEvent(false);
        private Thread monitor;
        private Process child;
        private volatile bool stopping;
        private IntPtr job = IntPtr.Zero;

        public Supervisor(Options options, RotatingLog log)
        {
            this.options = options;
            this.log = log;
        }

        public void Start()
        {
            job = KillOnCloseJob.AttachCurrentProcess();
            log.Write("Serviço iniciado. Node: " + options.Node + " | servidor: " + options.Main);
            monitor = new Thread(Run);
            monitor.IsBackground = true;
            monitor.Start();
        }

        private void Run()
        {
            int failures = 0;
            while (!stopping)
            {
                DateTime started = DateTime.UtcNow;
                Process process = StartChild();
                string what;
                if (process == null)
                {
                    if (stopping) break;
                    // O Node não abriu (node.exe ausente ou preso pelo antivírus): conta como
                    // uma queda e tenta de novo. Antes, o supervisor desistia e o serviço
                    // ficava "Em execução" sem servidor.
                    what = "O Node não iniciou";
                }
                else
                {
                    process.WaitForExit();
                    int code;
                    lock (sync)
                    {
                        // Só uma thread cuida do processo. Se a parada já foi pedida,
                        // ele é do Stop(); senão, é daqui, e o Stop() não o vê mais (child =
                        // null). Antes, as duas threads podiam usá-lo ao mesmo tempo, e a que
                        // chegava depois achava o processo já descartado e derrubava o serviço.
                        if (stopping) break;
                        if (options.TestPauseOnExitMs > 0)
                        {
                            log.Write("Pausa de teste antes de tratar a saída do Node.");
                            Thread.Sleep(options.TestPauseOnExitMs);
                        }
                        code = process.ExitCode;
                        child = null;
                    }
                    process.Dispose();
                    what = "O servidor parou sozinho (código " + code + ")";
                }

                if (DateTime.UtcNow - started > StableRun) failures = 0;
                int delay = RestartDelaysSeconds[Math.Min(failures, RestartDelaysSeconds.Length - 1)];
                failures++;
                log.Write(string.Format("{0}. Tentando de novo em {1} s (tentativa {2}).", what, delay, failures));
                if (stopRequested.WaitOne(TimeSpan.FromSeconds(delay))) break;
            }
        }

        private Process StartChild()
        {
            lock (sync)
            {
                if (stopping) return null;
                ProcessStartInfo info = new ProcessStartInfo(options.Node);
                info.Arguments = Quote(options.Main) + " --config " + Quote(options.Config) + " --controle-stdin";
                info.WorkingDirectory = Path.GetDirectoryName(options.Main);
                info.UseShellExecute = false;
                info.CreateNoWindow = true;
                info.RedirectStandardInput = true;
                info.RedirectStandardOutput = true;
                info.RedirectStandardError = true;
                info.StandardOutputEncoding = Encoding.UTF8;
                info.StandardErrorEncoding = Encoding.UTF8;
                Process process = new Process();
                process.StartInfo = info;
                process.OutputDataReceived += delegate (object sender, DataReceivedEventArgs e)
                {
                    if (e.Data != null) log.Write("[servidor] " + e.Data);
                };
                process.ErrorDataReceived += delegate (object sender, DataReceivedEventArgs e)
                {
                    if (e.Data != null) log.Write("[servidor:erro] " + e.Data);
                };
                try
                {
                    process.Start();
                }
                catch (Exception error)
                {
                    log.Write("Não foi possível iniciar o Node: " + error.Message);
                    process.Dispose();
                    return null;
                }
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                child = process;
                log.Write("Servidor iniciado (processo " + process.Id + ").");
                return process;
            }
        }

        /// <summary>Pede o encerramento limpo; força só depois de esperar.</summary>
        public void Stop()
        {
            stopping = true;
            stopRequested.Set();
            Process process;
            lock (sync) { process = child; }
            if (process != null)
            {
                try
                {
                    if (!process.HasExited)
                    {
                        log.Write("Pedindo ao servidor para encerrar (processo " + process.Id + ").");
                        process.StandardInput.WriteLine("stop");
                        process.StandardInput.Close();
                    }
                }
                catch (Exception error)
                {
                    log.Write("Não foi possível pedir o encerramento: " + error.Message);
                }
                try
                {
                    if (process.WaitForExit(GracefulStopMilliseconds))
                    {
                        log.Write("Servidor encerrado de forma limpa (código " + process.ExitCode + ").");
                    }
                    else
                    {
                        log.Write("O servidor não encerrou em 15 s; forçando.");
                        try { process.Kill(); } catch (Exception) { }
                        process.WaitForExit(5000);
                    }
                }
                catch (Exception error)
                {
                    log.Write("Erro ao acompanhar o encerramento: " + error.Message);
                }
                finally
                {
                    lock (sync) { child = null; }
                    process.Dispose();
                }
            }
            if (monitor != null) monitor.Join(5000);
            log.Write("Serviço parado.");
        }

        private static string Quote(string value)
        {
            return "\"" + value.Replace("\"", "\\\"") + "\"";
        }
    }

    internal sealed class PdvWindowsService : ServiceBase
    {
        public const string Name = "PDVConveniencia";
        private readonly Supervisor supervisor;

        public PdvWindowsService(Supervisor supervisor)
        {
            this.supervisor = supervisor;
            ServiceName = Name;
            CanStop = true;
            CanShutdown = true;
            AutoLog = true;
        }

        protected override void OnStart(string[] args)
        {
            supervisor.Start();
        }

        protected override void OnStop()
        {
            RequestAdditionalTime(25000);
            supervisor.Stop();
        }

        protected override void OnShutdown()
        {
            RequestAdditionalTime(25000);
            supervisor.Stop();
        }
    }

    internal static class Program
    {
        private static int Main(string[] args)
        {
            Options options;
            try
            {
                options = Options.Parse(args);
            }
            catch (ArgumentException error)
            {
                System.Console.Error.WriteLine(error.Message);
                return 2;
            }

            RotatingLog log = new RotatingLog(options.Logs, options.Console);
            Supervisor supervisor = new Supervisor(options, log);

            if (!options.Console)
            {
                ServiceBase.Run(new PdvWindowsService(supervisor));
                return 0;
            }

            // Modo terminal (testes): "stop", fim da entrada ou Ctrl+C encerram.
            ManualResetEvent done = new ManualResetEvent(false);
            System.Console.CancelKeyPress += delegate (object sender, ConsoleCancelEventArgs e)
            {
                e.Cancel = true;
                done.Set();
            };
            supervisor.Start();
            Thread reader = new Thread(delegate ()
            {
                string line;
                while ((line = System.Console.In.ReadLine()) != null)
                {
                    if (line.Trim() == "stop") break;
                }
                done.Set();
            });
            reader.IsBackground = true;
            reader.Start();
            done.WaitOne();
            supervisor.Stop();
            return 0;
        }
    }
}
