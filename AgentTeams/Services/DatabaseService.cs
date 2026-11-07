using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using AgentTeams.Models;
using Microsoft.Data.Sqlite;

namespace AgentTeams.Services;

/// <summary>
/// SQLite 持久化。数据目录按可用性自动选择：
/// 已有数据库的目录（可写）优先 → %LOCALAPPDATA%\AgentTeams → 程序目录 data → %TEMP%\AgentTeams。
/// API Key 经 DPAPI 加密后入库，读取时解密（旧版明文自动兼容）。
/// </summary>
public class DatabaseService
{
    private readonly string _connectionString;

    /// <summary>实际使用的数据目录（自动选择第一个可写的位置）。</summary>
    /// <summary>已解析的数据目录（静态暴露，供头像缓存等服务复用）。</summary>
    public static string ResolvedDataDirectory { get; private set; } = "";

    public string DataDirectory { get; }

    /// <summary>SQLite 数据库文件完整路径。</summary>
    public string DbPath { get; }

    public DatabaseService()
    {
        DataDirectory = ResolveDataDirectory();
        ResolvedDataDirectory = DataDirectory;
        DbPath = Path.Combine(DataDirectory, "agentteams.db");
        _connectionString = $"Data Source={DbPath}";
        try
        {
            Initialize();
        }
        catch (Exception ex)
        {
            throw new IOException($"数据库初始化失败（{DbPath}）：{ex.Message}", ex);
        }
    }

    /// <summary>
    /// 数据目录解析，两步（v8.47 起）：
    /// ① **先找已有的库**：只要某个候选目录里已经有 agentteams.db，而且该目录可写，就直接沿用它；
    /// ② 没有旧库时，才按 %LOCALAPPDATA%\AgentTeams → 程序目录 data → %TEMP%\AgentTeams 的顺序新建。
    /// 第 ① 步很重要：否则"把程序换个目录运行"（Debug 换 Release、整个程序文件夹挪走）会静默打开一个空库，
    /// 用户看到的是"所有 AI 成员和聊天记录都没了"。规则是：**有旧数据就继续用旧数据**。
    /// </summary>
    private static string ResolveDataDirectory()
    {
        var candidates = new (string Root, string Sub)[]
        {
            (Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AgentTeams"),
            (AppContext.BaseDirectory, "data"),
            (Path.GetTempPath(), "AgentTeams"),
        };

        var failures = new List<string>();

        // ① 已有数据库且可写 → 直接沿用（保持数据连续）
        foreach (var (root, sub) in candidates)
        {
            if (string.IsNullOrWhiteSpace(root)) continue;
            try
            {
                var dir = Path.Combine(root, sub);
                if (!File.Exists(Path.Combine(dir, "agentteams.db"))) continue;
                if (TryProbeWrite(dir, out var err)) return dir;
                failures.Add($"{dir}（已有数据库但不可写）→ {err}");
            }
            catch (Exception ex)
            {
                failures.Add($"{(string.IsNullOrEmpty(root) ? "?" : root)} → {ex.Message}");
            }
        }

        // ② 没有旧库：按顺序找第一个可写的目录
        foreach (var (root, sub) in candidates)
        {
            if (string.IsNullOrWhiteSpace(root)) continue;
            string dir;
            try { dir = Path.Combine(root, sub); }
            catch { continue; }
            if (TryProbeWrite(dir, out var err)) return dir;
            failures.Add($"{dir} → {err}");
        }

        throw new IOException("无法创建数据目录，已尝试：\n" + string.Join("\n", failures));
    }

    /// <summary>创建目录并做一次真实写入，确认它可用。</summary>
    private static bool TryProbeWrite(string dir, out string error)
    {
        try
        {
            Directory.CreateDirectory(dir);
            var probe = Path.Combine(dir, ".write-test");
            File.WriteAllText(probe, "ok");
            File.Delete(probe);
            error = "";
            return true;
        }
        catch (Exception ex)
        {
            error = ex.Message;
            return false;
        }
    }

    private void Initialize()
    {
        using var conn = Open();
        using (var cmd = conn.CreateCommand())
        {
            cmd.CommandText = @"
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider TEXT,
    base_url TEXT,
    model TEXT,
    api_key TEXT,
    system_prompt TEXT,
    avatar_color TEXT,
    avatar TEXT,
    created_at TEXT
);
CREATE TABLE IF NOT EXISTS groups (
    id TEXT PRIMARY KEY,
    name TEXT,
    description TEXT,
    group_system_prompt TEXT,
    created_at TEXT
);
CREATE TABLE IF NOT EXISTS group_agents (
    group_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    PRIMARY KEY (group_id, agent_id)
);
CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL,
    agent_id TEXT,
    agent_name TEXT,
    role INTEGER NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_group ON messages(group_id, created_at);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workspace_identities (
    workspace_path TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    persona TEXT,
    knowledge TEXT,
    skills TEXT,
    updated_at TEXT,
    PRIMARY KEY (workspace_path, agent_id)
);
CREATE TABLE IF NOT EXISTS identity_docs (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    name TEXT NOT NULL,
    path TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS identity_chunks (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    chunk_no INTEGER NOT NULL,
    text TEXT NOT NULL,
    line_from INTEGER NOT NULL DEFAULT 0,
    vec BLOB,
    dim INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_chunks_card ON identity_chunks(card_id, doc_id);";
            cmd.ExecuteNonQuery();
        }

        // 旧库迁移：按需补齐新列（幂等）
        EnsureColumn(conn, "agents", "temperature", "temperature REAL NOT NULL DEFAULT 0.7");
        EnsureColumn(conn, "agents", "max_tokens", "max_tokens INTEGER NOT NULL DEFAULT 0");
        EnsureColumn(conn, "agents", "top_p", "top_p REAL NOT NULL DEFAULT 1.0");
        EnsureColumn(conn, "agents", "avatar_image", "avatar_image TEXT");
        EnsureColumn(conn, "agents", "a2a_url", "a2a_url TEXT");
        EnsureColumn(conn, "workspace_identities", "skills", "skills TEXT");
        EnsureColumn(conn, "groups", "mode", "mode TEXT NOT NULL DEFAULT 'Parallel'");
        EnsureColumn(conn, "groups", "kind", "kind TEXT NOT NULL DEFAULT 'group'");
        EnsureColumn(conn, "groups", "host_agent_id", "host_agent_id TEXT");
        // v8.81：工作区群聊（kind='work'）绑定哪个文件夹、来自哪个群
        EnsureColumn(conn, "groups", "workspace_path", "workspace_path TEXT");
        EnsureColumn(conn, "groups", "workspace_group_id", "workspace_group_id TEXT");
        EnsureColumn(conn, "group_agents", "muted", "muted INTEGER NOT NULL DEFAULT 0");
        EnsureColumn(conn, "group_agents", "nickname", "nickname TEXT");
            EnsureColumn(conn, "group_agents", "role", "role TEXT");
        EnsureColumn(conn, "messages", "prompt_tokens", "prompt_tokens INTEGER");
        EnsureColumn(conn, "messages", "completion_tokens", "completion_tokens INTEGER");
        EnsureColumn(conn, "messages", "images", "images TEXT");
    }

    // ==================== v21.4（P3）：身份卡知识库 ====================

    /// <summary>一份知识库文档的概要（含片段数）。</summary>
    public sealed record IdentityDoc(string Id, string CardId, string Name, string? Path, int ChunkCount);

    /// <summary>一条可直接参与检索的片段。</summary>
    public sealed record IdentityChunk(string Text, int LineFrom, string DocName, float[] Vec);

    /// <summary>写入一份文档及其全部片段（一个事务）。</summary>
    public void AddIdentityDoc(string cardId, string name, string? path,
        List<(int ChunkNo, string Text, int LineFrom, float[] Vec)> chunks)
    {
        using var conn = Open();
        using var tx = conn.BeginTransaction();
        var docId = Guid.NewGuid().ToString("N");

        using (var cmd = conn.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = "INSERT INTO identity_docs(id, card_id, name, path, created_at) VALUES($i,$c,$n,$p,$t)";
            cmd.Parameters.AddWithValue("$i", docId);
            cmd.Parameters.AddWithValue("$c", cardId);
            cmd.Parameters.AddWithValue("$n", name);
            cmd.Parameters.AddWithValue("$p", (object?)path ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$t", DateTime.UtcNow.ToString("o"));
            cmd.ExecuteNonQuery();
        }

        foreach (var (chunkNo, text, lineFrom, vec) in chunks)
        {
            using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = @"INSERT INTO identity_chunks(id, card_id, doc_id, chunk_no, text, line_from, vec, dim)
                                VALUES($i,$c,$d,$n,$t,$l,$v,$m)";
            cmd.Parameters.AddWithValue("$i", Guid.NewGuid().ToString("N"));
            cmd.Parameters.AddWithValue("$c", cardId);
            cmd.Parameters.AddWithValue("$d", docId);
            cmd.Parameters.AddWithValue("$n", chunkNo);
            cmd.Parameters.AddWithValue("$t", text);
            cmd.Parameters.AddWithValue("$l", lineFrom);
            cmd.Parameters.AddWithValue("$v", VecToBlob(vec));
            cmd.Parameters.AddWithValue("$m", vec.Length);
            cmd.ExecuteNonQuery();
        }

        tx.Commit();
    }

    /// <summary>某张身份卡下的所有文档（含片段数）。</summary>
    public List<IdentityDoc> ListIdentityDocs(string cardId)
    {
        var list = new List<IdentityDoc>();
        using var conn = Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = @"SELECT d.id, d.card_id, d.name, d.path,
                                   (SELECT COUNT(1) FROM identity_chunks c WHERE c.doc_id = d.id)
                            FROM identity_docs d WHERE d.card_id = $c ORDER BY d.created_at";
        cmd.Parameters.AddWithValue("$c", cardId);
        using var rdr = cmd.ExecuteReader();
        while (rdr.Read())
        {
            list.Add(new IdentityDoc(
                rdr.GetString(0), rdr.GetString(1), rdr.GetString(2),
                rdr.IsDBNull(3) ? null : rdr.GetString(3), rdr.GetInt32(4)));
        }
        return list;
    }

    /// <summary>某张身份卡下的所有片段（检索用；vec 可能为空 → 走关键词降级）。</summary>
    public List<IdentityChunk> ListIdentityChunks(string cardId)
    {
        var list = new List<IdentityChunk>();
        using var conn = Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = @"SELECT c.text, c.line_from, d.name, c.vec
                            FROM identity_chunks c JOIN identity_docs d ON d.id = c.doc_id
                            WHERE c.card_id = $c ORDER BY d.created_at, c.chunk_no";
        cmd.Parameters.AddWithValue("$c", cardId);
        using var rdr = cmd.ExecuteReader();
        while (rdr.Read())
        {
            var vec = rdr.IsDBNull(3) ? Array.Empty<float>() : BlobToVec((byte[])rdr[3]);
            list.Add(new IdentityChunk(rdr.GetString(0), rdr.GetInt32(1), rdr.GetString(2), vec));
        }
        return list;
    }

    /// <summary>清空某张身份卡的全部知识库。</summary>
    public void ClearIdentityDocs(string cardId)
    {
        using var conn = Open();
        using var tx = conn.BeginTransaction();
        using (var c1 = conn.CreateCommand())
        {
            c1.Transaction = tx;
            c1.CommandText = "DELETE FROM identity_chunks WHERE card_id=$c";
            c1.Parameters.AddWithValue("$c", cardId);
            c1.ExecuteNonQuery();
        }
        using (var c2 = conn.CreateCommand())
        {
            c2.Transaction = tx;
            c2.CommandText = "DELETE FROM identity_docs WHERE card_id=$c";
            c2.Parameters.AddWithValue("$c", cardId);
            c2.ExecuteNonQuery();
        }
        tx.Commit();
    }

    /// <summary>删掉一份文档（连同片段）。</summary>
    public void DeleteIdentityDoc(string docId)
    {
        using var conn = Open();
        using var tx = conn.BeginTransaction();
        using (var c1 = conn.CreateCommand())
        {
            c1.Transaction = tx;
            c1.CommandText = "DELETE FROM identity_chunks WHERE doc_id=$d";
            c1.Parameters.AddWithValue("$d", docId);
            c1.ExecuteNonQuery();
        }
        using (var c2 = conn.CreateCommand())
        {
            c2.Transaction = tx;
            c2.CommandText = "DELETE FROM identity_docs WHERE id=$d";
            c2.Parameters.AddWithValue("$d", docId);
            c2.ExecuteNonQuery();
        }
        tx.Commit();
    }

    private static byte[] VecToBlob(float[] v)
    {
        if (v.Length == 0) return Array.Empty<byte>();
        var bytes = new byte[v.Length * 4];
        Buffer.BlockCopy(v, 0, bytes, 0, bytes.Length);
        return bytes;
    }

    private static float[] BlobToVec(byte[] blob)
    {
        if (blob.Length < 4) return Array.Empty<float>();
        var v = new float[blob.Length / 4];
        Buffer.BlockCopy(blob, 0, v, 0, v.Length * 4);
        return v;
    }

    // ==================== 工作区身份（v9.08）====================

    /// <summary>读取某 AI 在某个工作区里设定的身份（没有就返回 null）。</summary>
    public WorkspaceIdentity? GetWorkspaceIdentity(string workspacePath, string agentId)
    {
        using var conn = Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT persona, knowledge, updated_at, skills FROM workspace_identities WHERE workspace_path=$p AND agent_id=$a";
        cmd.Parameters.AddWithValue("$p", workspacePath);
        cmd.Parameters.AddWithValue("$a", agentId);
        using var rdr = cmd.ExecuteReader();
        if (!rdr.Read()) return null;
        return new WorkspaceIdentity
        {
            WorkspacePath = workspacePath,
            AgentId = agentId,
            Persona = rdr.IsDBNull(0) ? "" : rdr.GetString(0),
            Knowledge = rdr.IsDBNull(1) ? "" : rdr.GetString(1),
            UpdatedAt = rdr.IsDBNull(2) ? "" : rdr.GetString(2),
            Skills = rdr.IsDBNull(3) ? "" : rdr.GetString(3),
        };
    }

    /// <summary>保存某 AI 在某个工作区里的身份（存在则覆盖）。</summary>
    public void UpsertWorkspaceIdentity(WorkspaceIdentity w)
    {
        using var conn = Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = @"INSERT INTO workspace_identities(workspace_path, agent_id, persona, knowledge, updated_at, skills)
VALUES($p, $a, $persona, $knowledge, $t, $skills)
ON CONFLICT(workspace_path, agent_id) DO UPDATE SET
  persona=excluded.persona, knowledge=excluded.knowledge, updated_at=excluded.updated_at,
  skills=excluded.skills;";
        cmd.Parameters.AddWithValue("$p", w.WorkspacePath);
        cmd.Parameters.AddWithValue("$a", w.AgentId);
        cmd.Parameters.AddWithValue("$persona", w.Persona ?? "");
        cmd.Parameters.AddWithValue("$knowledge", w.Knowledge ?? "");
        cmd.Parameters.AddWithValue("$t", w.UpdatedAt ?? DateTime.UtcNow.ToString("O"));
        cmd.Parameters.AddWithValue("$skills", w.Skills ?? "");
        cmd.ExecuteNonQuery();
    }

    private static void EnsureColumn(SqliteConnection conn, string table, string column, string ddl)
    {
        using (var cmd = conn.CreateCommand())
        {
            cmd.CommandText = $"PRAGMA table_info({table})";
            using var rdr = cmd.ExecuteReader();
            while (rdr.Read())
                if (string.Equals(rdr.GetString(1), column, StringComparison.OrdinalIgnoreCase))
                    return;
        }
        using var alter = conn.CreateCommand();
        alter.CommandText = $"ALTER TABLE {table} ADD COLUMN {ddl}";
        alter.ExecuteNonQuery();
    }

    private SqliteConnection Open()
    {
        var conn = new SqliteConnection(_connectionString);
        conn.Open();
        return conn;
    }

    // ============ Agent CRUD ============
    public List<Agent> ListAgents()
    {
        var list = new List<Agent>();
        using var conn = Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = @"SELECT id,name,provider,base_url,model,api_key,system_prompt,avatar_color,avatar,created_at,temperature,max_tokens,top_p,avatar_image,a2a_url
FROM agents ORDER BY created_at";
        using var rdr = cmd.ExecuteReader();
        while (rdr.Read())
            list.Add(ReadAgent(rdr));
        return list;
    }

    public void UpsertAgent(Agent a)
    {
        using var conn = Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = @"
INSERT INTO agents(id,name,provider,base_url,model,api_key,system_prompt,avatar_color,avatar,created_at,temperature,max_tokens,top_p,avatar_image,a2a_url)
VALUES($id,$name,$provider,$base_url,$model,$api_key,$system_prompt,$avatar_color,$avatar,$created_at,$temperature,$max_tokens,$top_p,$avatar_image,$a2a_url)
ON CONFLICT(id) DO UPDATE SET
  name=excluded.name, provider=excluded.provider, base_url=excluded.base_url,
  model=excluded.model, api_key=excluded.api_key, system_prompt=excluded.system_prompt,
  avatar_color=excluded.avatar_color, avatar=excluded.avatar,
  temperature=excluded.temperature, max_tokens=excluded.max_tokens, top_p=excluded.top_p,
  avatar_image=excluded.avatar_image, a2a_url=excluded.a2a_url;";
        cmd.Parameters.AddWithValue("$id", a.Id);
        cmd.Parameters.AddWithValue("$name", a.Name);
        cmd.Parameters.AddWithValue("$provider", a.Provider);
        cmd.Parameters.AddWithValue("$base_url", a.BaseUrl);
        cmd.Parameters.AddWithValue("$model", a.Model);
        cmd.Parameters.AddWithValue("$api_key", CryptoService.Protect(a.ApiKey));
        cmd.Parameters.AddWithValue("$system_prompt", a.SystemPrompt);
        cmd.Parameters.AddWithValue("$avatar_color", a.AvatarColor);
        cmd.Parameters.AddWithValue("$avatar", a.Avatar);
        cmd.Parameters.AddWithValue("$created_at", a.CreatedAt.ToString("O"));
        cmd.Parameters.AddWithValue("$temperature", a.Temperature);
        cmd.Parameters.AddWithValue("$max_tokens", a.MaxTokens);
        cmd.Parameters.AddWithValue("$top_p", a.TopP);
        cmd.Parameters.AddWithValue("$avatar_image", (object?)a.AvatarImage ?? "");
        cmd.Parameters.AddWithValue("$a2a_url", a.A2AUrl ?? "");
        cmd.ExecuteNonQuery();
    }

    public void DeleteAgent(string id)
    {
        using var conn = Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "DELETE FROM group_agents WHERE agent_id=$id; DELETE FROM agents WHERE id=$id;";
        cmd.Parameters.AddWithValue("$id", id);
        cmd.ExecuteNonQuery();
    }

    private static Agent ReadAgent(SqliteDataReader r) => new()
    {
        Id = r.GetString(0),
        Name = r.GetString(1),
        Provider = r.IsDBNull(2) ? "custom" : r.GetString(2),
        BaseUrl = r.IsDBNull(3) ? "" : r.GetString(3),
        Model = r.IsDBNull(4) ? "" : r.GetString(4),
        ApiKey = r.IsDBNull(5) ? "" : CryptoService.Unprotect(r.GetString(5)),
        SystemPrompt = r.IsDBNull(6) ? "" : r.GetString(6),
        AvatarColor = r.IsDBNull(7) ? "#000000" : r.GetString(7),
        Avatar = r.IsDBNull(8) ? "AI" : r.GetString(8),
        CreatedAt = r.IsDBNull(9) ? DateTime.UtcNow : DateTime.Parse(r.GetString(9)),
        Temperature = r.IsDBNull(10) ? 0.7 : r.GetDouble(10),
        MaxTokens = r.IsDBNull(11) ? 0 : r.GetInt32(11),
        TopP = r.IsDBNull(12) ? 1.0 : r.GetDouble(12),
        AvatarImage = ResolveAvatarPath(r.FieldCount > 13 && !r.IsDBNull(13) ? r.GetString(13) : ""),
A2AUrl = r.FieldCount > 14 && !r.IsDBNull(14) ? r.GetString(14) : "",
    };

    /// <summary>
    /// 头像路径自愈（v8.47）：库里的 avatar_image 存的是**绝对路径**，
    /// 一旦"程序换了目录"（Debug → Release）或旧目录被删掉，位图加载失败是**静默**的，
    /// 用户只会看到头像莫名其妙变回"单字 + 底色"。
    /// 这里在"原路径不存在"时退回到**当前数据目录**下 avatars\ 里的同名文件，
    /// 于是把整个程序文件夹搬走 / 删掉旧版本都不会丢头像。
    /// </summary>
    private static string ResolveAvatarPath(string stored)
    {
        if (string.IsNullOrWhiteSpace(stored)) return "";
        try
        {
            if (File.Exists(stored)) return stored;
            var fallback = Path.Combine(ResolvedDataDirectory, "avatars", Path.GetFileName(stored));
            if (File.Exists(fallback)) return fallback;
        }
        catch { /* 路径非法等异常忽略，按原值返回 */ }
        return stored;   // 都找不到就原样返回（界面自然回落到"单字 + 底色"头像）
    }

    // ============ Group CRUD ============
    public List<Group> ListGroups()
    {
        var list = new List<Group>();
        using var conn = Open();
        using (var cmd = conn.CreateCommand())
        {
            cmd.CommandText = @"SELECT id,name,description,group_system_prompt,mode,host_agent_id,created_at,kind,workspace_path,workspace_group_id
FROM groups ORDER BY created_at";
            using var rdr = cmd.ExecuteReader();
            while (rdr.Read())
            {
                list.Add(new Group
                {
                    Id = rdr.GetString(0),
                    Name = rdr.IsDBNull(1) ? "" : rdr.GetString(1),
                    Description = rdr.IsDBNull(2) ? "" : rdr.GetString(2),
                    GroupSystemPrompt = rdr.IsDBNull(3) ? "" : rdr.GetString(3),
                    Mode = !rdr.IsDBNull(4) && Enum.TryParse<GroupMode>(rdr.GetString(4), out var m)
                        ? m : GroupMode.Parallel,
                    HostAgentId = rdr.IsDBNull(5) ? null : rdr.GetString(5),
                    Kind = rdr.FieldCount > 7 && !rdr.IsDBNull(7) ? rdr.GetString(7) : "group",
                    WorkspacePath = rdr.FieldCount > 8 && !rdr.IsDBNull(8) ? rdr.GetString(8) : "",
                    WorkspaceGroupId = rdr.FieldCount > 9 && !rdr.IsDBNull(9) ? rdr.GetString(9) : "",
                    CreatedAt = rdr.IsDBNull(6) ? DateTime.UtcNow : DateTime.Parse(rdr.GetString(6)),
                });
            }
        }
        using (var cmd = conn.CreateCommand())
        {
            cmd.CommandText = "SELECT group_id, agent_id, muted, nickname, role FROM group_agents";
            var byId = new Dictionary<string, Group>();
            foreach (var g in list) byId[g.Id] = g;
            using var rdr = cmd.ExecuteReader();
            while (rdr.Read())
            {
                if (!byId.TryGetValue(rdr.GetString(0), out var g)) continue;
                var agentId = rdr.GetString(1);
                g.AgentIds.Add(agentId);
                if (!rdr.IsDBNull(2) && rdr.GetInt32(2) != 0)
                    g.MutedAgentIds.Add(agentId);
                if (rdr.FieldCount > 3 && !rdr.IsDBNull(3) && rdr.GetString(3).Length > 0)
                    g.Nicknames[agentId] = rdr.GetString(3);
                if (rdr.FieldCount > 4 && !rdr.IsDBNull(4) && rdr.GetString(4).Length > 0)
                    g.Roles[agentId] = rdr.GetString(4);
            }
        }
        return list;
    }

    public void UpsertGroup(Group g)
    {
        using var conn = Open();
        using var tx = conn.BeginTransaction();
        using (var cmd = conn.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = @"
INSERT INTO groups(id,name,description,group_system_prompt,mode,host_agent_id,created_at,kind,workspace_path,workspace_group_id)
VALUES($id,$name,$description,$gsp,$mode,$host,$created_at,$kind,$wpath,$wgroup)
ON CONFLICT(id) DO UPDATE SET
  name=excluded.name, description=excluded.description,
  group_system_prompt=excluded.group_system_prompt,
  mode=excluded.mode, host_agent_id=excluded.host_agent_id, kind=excluded.kind,
  workspace_path=excluded.workspace_path, workspace_group_id=excluded.workspace_group_id;";
            cmd.Parameters.AddWithValue("$id", g.Id);
            cmd.Parameters.AddWithValue("$name", g.Name);
            cmd.Parameters.AddWithValue("$description", g.Description);
            cmd.Parameters.AddWithValue("$gsp", g.GroupSystemPrompt);
            cmd.Parameters.AddWithValue("$mode", g.Mode.ToString());
            cmd.Parameters.AddWithValue("$host", (object?)g.HostAgentId ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$created_at", g.CreatedAt.ToString("O"));
            cmd.Parameters.AddWithValue("$kind", string.IsNullOrEmpty(g.Kind) ? "group" : g.Kind);
            cmd.Parameters.AddWithValue("$wpath", g.WorkspacePath ?? "");
            cmd.Parameters.AddWithValue("$wgroup", g.WorkspaceGroupId ?? "");
            cmd.ExecuteNonQuery();
        }
        using (var cmd = conn.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = "DELETE FROM group_agents WHERE group_id=$id;";
            cmd.Parameters.AddWithValue("$id", g.Id);
            cmd.ExecuteNonQuery();
        }
        foreach (var aid in g.AgentIds)
        {
            using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            // v9.70：先占位再更新（原来只有 INSERT OR IGNORE，昵称/角色改了永远不生效）
            cmd.CommandText = "INSERT OR IGNORE INTO group_agents(group_id,agent_id,muted,nickname,role) VALUES($g,$a,$m,$n,$r);";
            cmd.Parameters.AddWithValue("$g", g.Id);
            cmd.Parameters.AddWithValue("$a", aid);
            cmd.Parameters.AddWithValue("$m", g.MutedAgentIds.Contains(aid) ? 1 : 0);
            cmd.Parameters.AddWithValue("$n",
                g.Nicknames.TryGetValue(aid, out var nk) && nk.Length > 0 ? nk : (object)DBNull.Value);
            cmd.Parameters.AddWithValue("$r",
                g.Roles.TryGetValue(aid, out var role) && role.Length > 0 ? role : (object)DBNull.Value);
            cmd.ExecuteNonQuery();

            cmd.CommandText = "UPDATE group_agents SET muted=$m, nickname=$n, role=$r WHERE group_id=$g AND agent_id=$a;";
            cmd.ExecuteNonQuery();
        }
        tx.Commit();
    }

    public void DeleteGroup(string id)
    {
        using var conn = Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = @"DELETE FROM group_agents WHERE group_id=$id;
DELETE FROM messages WHERE group_id=$id;
DELETE FROM groups WHERE id=$id;";
        cmd.Parameters.AddWithValue("$id", id);
        cmd.ExecuteNonQuery();
    }

    // ============ Message CRUD ============
    public void InsertMessage(ChatMessage m)
    {
        using var conn = Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = @"INSERT INTO messages(id,group_id,agent_id,agent_name,role,content,created_at,prompt_tokens,completion_tokens,images)
VALUES($id,$gid,$aid,$an,$role,$content,$ca,$pt,$ct,$images)";
        cmd.Parameters.AddWithValue("$id", m.Id);
        cmd.Parameters.AddWithValue("$gid", m.GroupId);
        cmd.Parameters.AddWithValue("$aid", (object?)m.AgentId ?? DBNull.Value);
        cmd.Parameters.AddWithValue("$an", (object?)m.AgentName ?? DBNull.Value);
        cmd.Parameters.AddWithValue("$role", (int)m.Role);
        cmd.Parameters.AddWithValue("$content", m.Content);
        cmd.Parameters.AddWithValue("$ca", m.CreatedAt.ToString("O"));
        cmd.Parameters.AddWithValue("$pt", (object?)m.PromptTokens ?? DBNull.Value);
        cmd.Parameters.AddWithValue("$ct", (object?)m.CompletionTokens ?? DBNull.Value);
        cmd.Parameters.AddWithValue("$images",
            m.Images.Count > 0 ? JsonSerializer.Serialize(m.Images) : DBNull.Value);
        cmd.ExecuteNonQuery();
    }

    public void DeleteMessage(string id)
    {
        using var conn = Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "DELETE FROM messages WHERE id=$id;";
        cmd.Parameters.AddWithValue("$id", id);
        cmd.ExecuteNonQuery();
    }

    public List<ChatMessage> ListMessages(string groupId)
    {
        var list = new List<ChatMessage>();
        using var conn = Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = @"SELECT id,group_id,agent_id,agent_name,role,content,created_at,prompt_tokens,completion_tokens,images
FROM messages WHERE group_id=$g ORDER BY created_at, rowid";
        cmd.Parameters.AddWithValue("$g", groupId);
        using var rdr = cmd.ExecuteReader();
        while (rdr.Read())
        {
            list.Add(new ChatMessage
            {
                Id = rdr.GetString(0),
                GroupId = rdr.GetString(1),
                AgentId = rdr.IsDBNull(2) ? null : rdr.GetString(2),
                AgentName = rdr.IsDBNull(3) ? null : rdr.GetString(3),
                Role = (MessageRole)rdr.GetInt32(4),
                Content = rdr.GetString(5),
                CreatedAt = DateTime.Parse(rdr.GetString(6)),
                PromptTokens = rdr.IsDBNull(7) ? null : rdr.GetInt32(7),
                CompletionTokens = rdr.IsDBNull(8) ? null : rdr.GetInt32(8),
                Images = rdr.IsDBNull(9) ? new List<string>() : ParseImages(rdr.GetString(9)),
            });
        }
        return list;
    }

    private static List<string> ParseImages(string json)
    {
        try
        {
            return JsonSerializer.Deserialize<List<string>>(json) ?? new List<string>();
        }
        catch
        {
            return new List<string>();
        }
    }

    // ============ 设置（键值） ============
    public string? GetSetting(string key)
    {
        using var conn = Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT value FROM settings WHERE key=$k";
        cmd.Parameters.AddWithValue("$k", key);
        return cmd.ExecuteScalar() as string;
    }

    public void SetSetting(string key, string value)
    {
        using var conn = Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "INSERT INTO settings(key,value) VALUES($k,$v) ON CONFLICT(key) DO UPDATE SET value=excluded.value";
        cmd.Parameters.AddWithValue("$k", key);
        cmd.Parameters.AddWithValue("$v", value);
        cmd.ExecuteNonQuery();
    }
}
