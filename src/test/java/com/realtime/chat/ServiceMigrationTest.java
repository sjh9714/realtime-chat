package com.realtime.chat;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import static org.assertj.core.api.Assertions.assertThat;

class ServiceMigrationTest {
  @Test void oldGroupDirectConversationAndKafkaMessageKeepTheirIdentifiers() {
    try (var postgres = new PostgreSQLContainer<>("postgres:16-alpine")) {
      postgres.start();
      var source = new DriverManagerDataSource(postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword());
      Flyway.configure().dataSource(source).target("2").load().migrate();
      var sql = new JdbcTemplate(source);
      sql.update("insert into users(id,email,password,nickname) values(1,'legacy@example.com','test','기존 팀원')");
      sql.update("insert into chat_rooms(id,name,type,created_by) values(1,'기존 스터디','GROUP',1),(2,null,'DIRECT',1)");
      sql.update("insert into chat_room_members(room_id,user_id) values(1,1),(2,1)");
      sql.update("insert into messages(id,message_key,client_message_id,room_id,sender_id,content,kafka_partition,kafka_offset) values(1,'00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002',1,1,'보존할 대화',0,123)");
      Flyway.configure().dataSource(source).load().migrate();
      assertThat(sql.queryForList("select owner_id from chat_rooms order by id", Long.class)).containsExactly(1L,1L);
      assertThat(sql.queryForObject("select count(*) from chat_room_members", Integer.class)).isEqualTo(2);
      assertThat(sql.queryForObject("select content from messages where id=1 and kafka_partition=0 and kafka_offset=123 and client_message_id='00000000-0000-0000-0000-000000000002'", String.class)).isEqualTo("보존할 대화");
      assertThat(sql.queryForObject("select count(*) from chat_rooms where closed_at is null", Integer.class)).isEqualTo(2);
    }
  }
}
